import "server-only";
import { prisma } from "@/lib/prisma";
import { canTransitionPaymentStatus, type PaymentStatus } from "@/lib/order-utils";
import { moneyToCents } from "@/lib/commerce/money";
import { notifyPaymentApplied } from "@/lib/notifications/events";
import { recordReconciliationCase, type ReconciliationClient } from "@/lib/payments/reconciliation";
import type { PaymentProvider } from "@/lib/generated/prisma/enums";
import type { ProviderEventStatus } from "@/lib/payments/types";

/**
 * An event already authenticated by a provider adapter. There is deliberately NO order or merchant reference here: a
 * financial event is attached to a payment only through the provider's own authenticated payment identifier
 * (`providerPaymentId`, Paymob's HMAC-protected `order.id`). A reference echoed back by the provider that the provider
 * does not sign could be changed by whoever delivers the request, and so can never select a payment.
 */
export type VerifiedPaymentEvent = { provider: PaymentProvider; providerEventId: string; providerPaymentId: string; eventType: string; status: ProviderEventStatus; amountCents: number; currency: string };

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
  if (typeof target === "string") return target.includes(constraint);
  if (Array.isArray(target)) return target.some((t) => String(t).includes(constraint));
  // With the pg driver adapter (what Nexora runs on) Prisma gives no `target`: the constraint's name appears only inside
  // `meta.driverAdapterError.cause`. Search the whole metadata, or a real concurrent double collection is not recognized.
  try { return JSON.stringify(meta ?? "").includes(constraint); } catch { return false; }
}

/** Statuses that describe money actually held, collected or returned. An authenticated event of this kind that is NOT applied needs a human. */
const MONEY_STATUSES: ReadonlySet<ProviderEventStatus> = new Set<ProviderEventStatus>(["PAID", "AUTHORIZED", "REFUNDED", "PARTIALLY_REFUNDED", "REFUND_REPORTED"]);
type NotAppliedReason = "unknown_payment" | "refund_reported" | "transition_not_allowed" | "already_collected" | "second_collection" | "amount_mismatch" | "currency_mismatch";

/**
 * An authenticated provider event that changed nothing. It is never silent: a collection that cannot be applied
 * (a payment cancelled mid-checkout, a second collection, an amount that is not the order's) means a customer may have
 * been charged for something Nexora did not record, so those are logged at error level for reconciliation. Only
 * identifiers and statuses are logged, never the callback payload or any customer data.
 */
async function reportNotApplied(db: ReconciliationClient, event: VerifiedPaymentEvent, reason: NotAppliedReason, payment?: { id: string; orderId: string; status: PaymentStatus }) {
  const needsReconciliation = MONEY_STATUSES.has(event.status) || (event.status === "CANCELLED" && (payment?.status === "PAID" || payment?.status === "AUTHORIZED"));
  const details = { reason, provider: event.provider, providerPaymentId: event.providerPaymentId, providerEventId: event.providerEventId, eventStatus: event.status, paymentId: payment?.id, orderId: payment?.orderId, paymentStatus: payment?.status };
  if (needsReconciliation) {
    console.error("commerce.payment.reconciliation_required", details);
    // Phase 6: the same authenticated event becomes a durable, reviewable case (idempotent; see lib/payments/reconciliation.ts).
    // It runs on the caller's transaction client, so a failed insert rolls the processing back and the webhook answers 500
    // (the provider redelivers) rather than losing the case.
    await recordReconciliationCase(db, { provider: event.provider, reason, eventType: event.eventType, eventStatus: event.status, providerPaymentId: event.providerPaymentId, providerEventId: event.providerEventId, payment, signedAmountCents: event.amountCents, currency: event.currency });
  } else console.info("commerce.payment.event_not_applied", details);
}

/** Persist only events already authenticated by a configured provider adapter. */
export async function processVerifiedPaymentEvent(event: VerifiedPaymentEvent): Promise<"processed" | "duplicate" | "ignored"> {
  let matched: { id: string; status: PaymentStatus } | undefined;
  try {
    return await prisma.$transaction(async (tx) => {
      const located = await tx.payment.findFirst({ where: { provider: event.provider, providerPaymentId: event.providerPaymentId }, select: { id: true } });
      // Phase 6.1: serialize with administrator refund recording, which locks the same row. Everything below decides from the
      // row as it is AFTER the lock, so a callback that was waiting behind a committed refund sees PARTIALLY_REFUNDED / REFUNDED
      // and can no longer write a stale status over it (a lost update: callback reads PENDING, an administrator then records a
      // refund, the callback's unconditional update sets PAID). Lock order is always Payment first, so no deadlock with
      // recordVerifiedRefund.
      let exact = null;
      if (located) {
        await tx.$queryRaw`SELECT "id" FROM "Payment" WHERE "id" = ${located.id}::uuid FOR UPDATE`;
        exact = await tx.payment.findUnique({ where: { id: located.id }, include: { order: { select: { id: true, status: true, userId: true, orderNumber: true } } } });
      }
      // Exact match on the authenticated provider payment id, or nothing. An authenticated event that matches no stored
      // payment (for example an attempt that never stored its provider id) is never forced onto a payment by a
      // reference: it is reported for reconciliation and a person attaches it.
      const payment = exact;
      if (payment) matched = { id: payment.id, status: payment.status };
      if (!payment) { await reportNotApplied(tx, event, "unknown_payment"); return "ignored"; }
      // A refund report says "some refund happened", from authenticated fields, and nothing about how much. The
      // payment keeps its last verified status; the report is kept as an audit event (once) and flagged for a person.
      if (event.status === "REFUND_REPORTED") {
        const recorded = await tx.paymentEvent.createMany({ data: [{ paymentId: payment.id, provider: event.provider, providerEventId: event.providerEventId, eventType: event.eventType }], skipDuplicates: true });
        if (recorded.count === 0) return "duplicate";
        await reportNotApplied(tx, event, "refund_reported", payment);
        return "ignored";
      }
      // Audit trail for a collection that is recorded but not applied. Only PAID is recorded: it is the one status
      // that must stay traceable, and recording it cannot block a later legitimate delivery of the same transaction
      // because a transaction's amount and currency never change.
      const recordUnapplied = async (reason: NotAppliedReason) => {
        if (event.status === "PAID") await tx.paymentEvent.createMany({ data: [{ paymentId: payment.id, provider: event.provider, providerEventId: event.providerEventId, eventType: event.eventType }], skipDuplicates: true });
        await reportNotApplied(tx, event, reason, payment);
        return "ignored" as const;
      };
      // The amount and currency that count are the ones Nexora committed server-side, never the ones a callback claims.
      if (event.status === "PAID" || event.status === "AUTHORIZED") {
        if (event.currency.toUpperCase() !== payment.currency.toUpperCase()) return recordUnapplied("currency_mismatch");
        if (event.amountCents !== moneyToCents(payment.amount.toFixed(2))) return recordUnapplied("amount_mismatch");
      }
      const lateVerifiedSuccess = payment.status === "FAILED" && event.status === "PAID";
      if (!lateVerifiedSuccess && !canTransitionPaymentStatus(payment.status, event.status)) return recordUnapplied("transition_not_allowed");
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
        // Phase 6: a refunded payment WAS collected. Once an administrator records a refund the payment leaves PAID, so the
        // guard must keep counting PARTIALLY_REFUNDED / REFUNDED or a second payment could be "collected" on the same order.
        const alreadyCollected = await tx.payment.findFirst({ where: { orderId: payment.orderId, id: { not: payment.id }, status: { in: ["PAID", "PARTIALLY_REFUNDED", "REFUNDED"] } }, select: { id: true } });
        if (alreadyCollected) return recordUnapplied("already_collected");
      }
      const inserted = await tx.paymentEvent.createMany({ data: [{ paymentId: payment.id, provider: event.provider, providerEventId: event.providerEventId, eventType: event.eventType }], skipDuplicates: true });
      if (inserted.count === 0) return "duplicate";
      // A second, different successful transaction on a payment that is already PAID: the new transaction is recorded
      // above for audit, but it must not rewrite when the payment was collected.
      if (payment.status === "PAID" && event.status === "PAID") { await reportNotApplied(tx, event, "second_collection", payment); return "ignored"; }
      await tx.payment.update({ where: { id: payment.id, status: payment.status }, data: { status: event.status, providerPaymentId: payment.providerPaymentId ?? event.providerPaymentId, failureReason: event.status === "PAID" ? null : payment.failureReason, paidAt: event.status === "PAID" ? payment.paidAt ?? new Date() : payment.paidAt } });
      const orderConfirmed = event.status === "PAID" && payment.order.status === "PENDING";
      if (orderConfirmed) await tx.order.update({ where: { id: payment.orderId }, data: { status: "CONFIRMED" } });
      // Phase 7: tell the customer, in this transaction, ONLY about an event that was APPLIED just above (the payment row now
      // holds this status) and only once: a duplicate delivery returned earlier, as did every event that was merely recorded
      // for reconciliation (a stale PAID after a refund, a refund report, an amount mismatch). The figures come from the
      // persisted payment, never from the callback.
      if (event.status === "PAID" || event.status === "FAILED" || event.status === "CANCELLED") {
        await notifyPaymentApplied(tx, { id: payment.id, amount: payment.amount.toFixed(2), currency: payment.currency }, { id: payment.order.id, userId: payment.order.userId, orderNumber: payment.order.orderNumber, status: payment.order.status }, event.status, orderConfirmed);
      }
      // A failed online attempt leaves the order payable so the customer can
      // retry without creating a duplicate order or touching reserved stock.
      console.info("commerce.payment.event_processed", { paymentId: payment.id, provider: event.provider, eventType: event.eventType, status: event.status });
      return "processed";
    });
  } catch (error) {
    if (isUniqueViolation(error, "Payment_order_single_paid_collection")) {
      // Lost the race to another concurrent PAID event for this order. The database rejected the second
      // collection; nothing was corrupted, but the customer was charged twice and that must be reconciled.
      console.error("commerce.payment.reconciliation_required", { reason: "second_collection_race", provider: event.provider, providerPaymentId: event.providerPaymentId, providerEventId: event.providerEventId, eventStatus: event.status });
      // The losing transaction rolled back, so the durable case is written on its own (idempotent). If this write fails the
      // error propagates, the webhook answers 500 and the provider redelivers; the redelivery is then held as
      // `already_collected`, so the money cannot vanish between the rollback and the case.
      await recordReconciliationCase(prisma, { provider: event.provider, reason: "second_collection_race", eventType: event.eventType, eventStatus: event.status, providerPaymentId: event.providerPaymentId, providerEventId: event.providerEventId, payment: matched, signedAmountCents: event.amountCents, currency: event.currency });
      return "ignored";
    }
    throw error;
  }
}
