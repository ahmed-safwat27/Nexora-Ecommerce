import "server-only";
import { prisma } from "@/lib/prisma";
import { canTransitionPaymentStatus, type PaymentStatus } from "@/lib/order-utils";
import type { PaymentProvider } from "@/lib/generated/prisma/enums";

export type VerifiedPaymentEvent = { provider: PaymentProvider; providerEventId: string; providerPaymentId: string; orderReference?: string; eventType: string; status: PaymentStatus };

/**
 * True when `error` is a Postgres unique-violation (SQLSTATE 23505) raised by
 * the named constraint/index, surfaced through Prisma as P2002. Prisma maps
 * P2002 from the database's own error response, so this also works for
 * constraints (like the partial unique index below) that aren't declared in
 * schema.prisma.
 */
function isUniqueViolation(error: unknown, constraint: string): boolean {
  if (!(error instanceof Error) || !("code" in error) || error.code !== "P2002") return false;
  const meta = "meta" in error ? error.meta : undefined;
  const target = meta && typeof meta === "object" && "target" in meta ? meta.target : undefined;
  return typeof target === "string" ? target.includes(constraint) : Array.isArray(target) ? target.some((t) => String(t).includes(constraint)) : String(meta ?? "").includes(constraint);
}

/** Persist only events already authenticated by a configured provider adapter. */
export async function processVerifiedPaymentEvent(event: VerifiedPaymentEvent): Promise<"processed" | "duplicate" | "ignored"> {
  try {
    return await prisma.$transaction(async (tx) => {
      const exact = await tx.payment.findFirst({ where: { provider: event.provider, providerPaymentId: event.providerPaymentId }, include: { order: { select: { status: true } } } });
      const payment = exact ?? (event.orderReference ? await tx.payment.findFirst({ where: { provider: event.provider, providerPaymentId: null, order: { orderNumber: event.orderReference } }, orderBy: { createdAt: "desc" }, include: { order: { select: { status: true } } } }) : null);
      const lateVerifiedSuccess = payment?.status === "FAILED" && event.status === "PAID";
      if (!payment || (!lateVerifiedSuccess && !canTransitionPaymentStatus(payment.status, event.status))) return "ignored";
      if (event.status === "PAID") {
        // Application-level check: cheap fast path for the common case, but
        // NOT sufficient alone — two different Payment rows on the same
        // order can both pass this check concurrently under Read Committed
        // if two webhook deliveries race each other before either commits.
        // The "Payment_order_single_paid_collection" partial unique index
        // (see migrations/20260823190000_payment_single_collection_guard)
        // is the real guard: the update below will fail with a unique
        // violation if another payment on this order is already PAID,
        // which is caught below and treated as "ignored".
        const alreadyCollected = await tx.payment.findFirst({ where: { orderId: payment.orderId, id: { not: payment.id }, status: "PAID" }, select: { id: true } });
        if (alreadyCollected) return "ignored";
      }
      const inserted = await tx.paymentEvent.createMany({ data: [{ paymentId: payment.id, provider: event.provider, providerEventId: event.providerEventId, eventType: event.eventType }], skipDuplicates: true });
      if (inserted.count === 0) return "duplicate";
      await tx.payment.update({ where: { id: payment.id }, data: { status: event.status, providerPaymentId: payment.providerPaymentId ?? event.providerPaymentId, failureReason: event.status === "PAID" ? null : payment.failureReason, paidAt: event.status === "PAID" ? new Date() : payment.paidAt } });
      if (event.status === "PAID" && payment.order.status === "PENDING") await tx.order.update({ where: { id: payment.orderId }, data: { status: "CONFIRMED" } });
      // A failed online attempt leaves the order payable so the customer can
      // retry without creating a duplicate order or touching reserved stock.
      console.info("commerce.payment.event_processed", { paymentId: payment.id, provider: event.provider, eventType: event.eventType, status: event.status });
      return "processed";
    });
  } catch (error) {
    if (isUniqueViolation(error, "Payment_order_single_paid_collection")) {
      // Lost the race to another concurrent PAID event for this order. The
      // database rejected the second collection; nothing was corrupted.
      console.info("commerce.payment.double_collection_prevented", { provider: event.provider, providerPaymentId: event.providerPaymentId });
      return "ignored";
    }
    throw error;
  }
}
