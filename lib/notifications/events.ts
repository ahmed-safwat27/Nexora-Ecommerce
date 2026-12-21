import "server-only";

import type { Prisma } from "@/lib/generated/prisma/client";
import { NOTIFIED_ORDER_STATUSES, type NotifiedOrderStatus } from "./constants";
import type { SupportCategory } from "@/lib/support/model";
import { LOW_STOCK_THRESHOLD, stockCrossing, type NotificationEvent } from "./definitions";
import { emitToAdmins, emitToCustomer, type EmitResult, type NotificationDb } from "./service";

/**
 * Domain integration points (Phase 7). Each function receives the TRANSACTION CLIENT of the business transaction that commits
 * the source event and is called AFTER the business rows were written, so the notification commits (or rolls back) together
 * with them. Every input is a value the caller read from or wrote to the database a moment ago (an order, a payment, a refund
 * record, a ledger entry): none comes from a request body, a webhook body or a model.
 *
 * Rules enforced here, one per business invariant:
 *   - a notification describes the PERSISTED state, not what a callback claims (amounts come from the payment/refund row);
 *   - only genuine transitions notify (same status twice, an unrelated update, a stock change that does not cross the line: no);
 *   - failure to persist propagates to the caller, so the business transaction rolls back and is retried by its own owner.
 */

type Db = NotificationDb;

const toStatus = (value: string): NotifiedOrderStatus | null => (NOTIFIED_ORDER_STATUSES as readonly string[]).includes(value) ? (value as NotifiedOrderStatus) : null;

/** Order created. Notifies the customer (optional category) and every administrator (new order requiring attention). */
export async function notifyOrderPlaced(db: Db, order: { id: string; userId: string; orderNumber: string; totalPrice: string; currency: string; paymentMethod: "COD" | "ONLINE" }): Promise<void> {
  const facts = { orderId: order.id, orderNumber: order.orderNumber, amount: order.totalPrice, currency: order.currency };
  await emitToCustomer(db, order.userId, { type: "ORDER_PLACED", paymentMethod: order.paymentMethod, ...facts });
  await emitToAdmins(db, { type: "NEW_ORDER", ...facts });
}

/** Administrator moved an order to a new status. A "transition" to the same status is not an event. */
export async function notifyOrderStatusChanged(db: Db, order: { id: string; userId: string; orderNumber: string }, from: string, to: string): Promise<void> {
  const status = toStatus(to);
  if (from === to || !status) return;
  await emitToCustomer(db, order.userId, { type: "ORDER_STATUS_CHANGED", orderId: order.id, orderNumber: order.orderNumber, status });
}

type PaymentFacts = { id: string; amount: string; currency: string };
type PaymentOrder = { id: string; userId: string; orderNumber: string; status: string };

/**
 * An authenticated provider event was APPLIED to the payment (the status in the database changed). `orderConfirmed` is true
 * when the same transaction also moved the order from PENDING to CONFIRMED, so one notification covers both facts.
 * A cancelled order never receives payment-progress notifications, and a failed or cancelled attempt is only reported while
 * the order is still payable (PENDING), so a stale attempt cannot contradict an order that is already paid or being fulfilled.
 */
export async function notifyPaymentApplied(db: Db, payment: PaymentFacts, order: PaymentOrder, status: "PAID" | "FAILED" | "CANCELLED", orderConfirmed: boolean): Promise<void> {
  if (order.status === "CANCELLED") return;
  const common = { orderId: order.id, orderNumber: order.orderNumber, paymentId: payment.id };
  if (status === "PAID") {
    await emitToCustomer(db, order.userId, { type: "PAYMENT_CONFIRMED", ...common, amount: payment.amount, currency: payment.currency, orderConfirmed });
  } else if (order.status === "PENDING") {
    await emitToCustomer(db, order.userId, status === "FAILED"
      ? { type: "PAYMENT_FAILED", ...common, amount: payment.amount, currency: payment.currency }
      : { type: "PAYMENT_CANCELLED", ...common });
  }
}

/** An administrator recorded a cash-on-delivery collection (the compare-and-set on the payment succeeded). */
export async function notifyCodCollected(db: Db, payment: PaymentFacts, order: { id: string; userId: string; orderNumber: string }): Promise<void> {
  await emitToCustomer(db, order.userId, { type: "COD_COLLECTED", orderId: order.id, orderNumber: order.orderNumber, paymentId: payment.id, amount: payment.amount, currency: payment.currency });
}

/**
 * A refund was recorded by an administrator after checking it at the provider (Phase 6). The amount is the persisted
 * `PaymentRefundRecord.amount`. A `REFUND_REPORTED` provider event never reaches this function: it has no verified amount.
 */
export async function notifyRefundRecorded(db: Db, refund: { id: string; amount: string; currency: string }, order: { id: string; userId: string; orderNumber: string }, fullyRefunded: boolean): Promise<void> {
  await emitToCustomer(db, order.userId, { type: "REFUND_RECORDED", refundId: refund.id, orderId: order.id, orderNumber: order.orderNumber, amount: refund.amount, currency: refund.currency, fullyRefunded });
}

/**
 * A stock ledger entry was written. Notifies administrators only when this change crosses the low-stock line or reaches zero
 * for an active variant of an active product. The ledger entry id is the event identity, so a replay of the same change
 * cannot alert twice, while a later restock followed by another sale is a new ledger entry and a new alert.
 */
export async function notifyStockChange(db: Db & Pick<Prisma.TransactionClient, "productVariant">, change: { variantId: string; ledgerId: string; stockBefore: number; stockAfter: number }): Promise<EmitResult | null> {
  const crossing = stockCrossing(change.stockBefore, change.stockAfter, LOW_STOCK_THRESHOLD);
  if (!crossing) return null;
  const variant = await db.productVariant.findUnique({ where: { id: change.variantId }, select: { sku: true, name: true, status: true, product: { select: { name: true, status: true } } } });
  if (!variant || variant.status !== "ACTIVE" || variant.product.status !== "ACTIVE") return null;
  const base = { variantId: change.variantId, ledgerId: change.ledgerId, productName: variant.product.name, variantName: variant.name, sku: variant.sku };
  return emitToAdmins(db, crossing === "OUT" ? { type: "OUT_OF_STOCK", ...base } : { type: "LOW_STOCK", ...base, stock: change.stockAfter, threshold: LOW_STOCK_THRESHOLD });
}

/** A reconciliation case needs a person. Carries the reason code and (when linked) the order number, never amounts or customer data. */
export async function notifyReconciliationCase(db: Db, reconciliationCase: { id: string; reason: Extract<NotificationEvent, { type: "RECONCILIATION_REQUIRED" }>["reason"]; orderNumber?: string | null }): Promise<void> {
  await emitToAdmins(db, { type: "RECONCILIATION_REQUIRED", caseId: reconciliationCase.id, reason: reconciliationCase.reason, ...(reconciliationCase.orderNumber ? { orderNumber: reconciliationCase.orderNumber } : {}) });
}

// ---- Customer support (Phase 8) ----------------------------------------------------------------------------------------------
// Parameters are enum codes and ids only (never the subject or the message text), and every identity comes from a row the support
// transaction has just written: the persisted message id, or the id of the audit event of an administrator status change.

type SupportConversationFacts = { id: string; customerId: string };

/** A customer message was persisted: every administrator is told. `isNew` is true for the first message of a conversation. */
export async function notifySupportMessageReceived(db: Db, conversation: { id: string; category: SupportCategory }, messageId: string, isNew: boolean): Promise<void> {
  await emitToAdmins(db, { type: "SUPPORT_MESSAGE_RECEIVED", conversationId: conversation.id, messageId, category: conversation.category, isNew });
}

/** An administrator reply was persisted: the conversation's customer is told (and nobody else). */
export async function notifySupportReply(db: Db, conversation: SupportConversationFacts, messageId: string): Promise<void> {
  await emitToCustomer(db, conversation.customerId, { type: "SUPPORT_REPLY_RECEIVED", conversationId: conversation.id, messageId });
}

/** An audited administrator status change (resolved, closed or reopened): the customer is told. Reads and no-op changes never come here. */
export async function notifySupportStatusChanged(db: Db, conversation: SupportConversationFacts, auditEventId: string, status: Extract<NotificationEvent, { type: "SUPPORT_STATUS_CHANGED" }>["status"]): Promise<void> {
  await emitToCustomer(db, conversation.customerId, { type: "SUPPORT_STATUS_CHANGED", conversationId: conversation.id, auditEventId, status });
}
