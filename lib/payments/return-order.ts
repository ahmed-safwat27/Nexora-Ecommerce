import "server-only";
import { prisma } from "@/lib/prisma";
import { parseReturnReference, type ReturnParams } from "@/lib/payments/return-reference";

export { parseReturnReference, type ReturnReference } from "@/lib/payments/return-reference";

/**
 * The signed-in customer's order id for this return, or `null` when it cannot be resolved to one of their own orders.
 * Read-only. A return with NO reference resolves to nothing (the order list), never to "their latest online order": a
 * guess could show the customer a different order from the one they just paid for, and Paymob's documented redirect
 * always carries its order id.
 */
export async function findReturnOrderId(userId: string, params: ReturnParams): Promise<string | null> {
  const reference = parseReturnReference(params);
  if (reference.kind === "invalid" || reference.kind === "none") return null;
  if (reference.kind === "provider-order") {
    const payment = await prisma.payment.findFirst({ where: { provider: "PAYMOB", providerPaymentId: reference.providerOrderId, order: { userId, paymentMethod: "ONLINE" } }, select: { orderId: true } });
    return payment?.orderId ?? null;
  }
  const order = await prisma.order.findFirst({ where: { userId, paymentMethod: "ONLINE", orderNumber: reference.orderNumber }, select: { id: true } });
  return order?.id ?? null;
}
