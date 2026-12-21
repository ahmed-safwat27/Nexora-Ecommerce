import { z } from "@/lib/zod";

import type { NotificationType } from "@/lib/generated/prisma/enums";
import { SUPPORT_CATEGORIES, type SupportCategory } from "@/lib/support/model";
import {
  ADMIN_NOTIFICATION_TYPES, NOTIFIED_ORDER_STATUSES, NOTIFIED_SUPPORT_STATUSES, RECONCILIATION_NOTIFICATION_REASONS,
  type NotificationAudienceName,
} from "./constants";

/**
 * Typed notification definitions (Phase 7).
 *
 * This module is the ONLY place that decides what a trusted notification is. A notification is built from a typed server-side
 * `NotificationEvent` (derived from a committed business event), validated against a strict schema, and given a stable event
 * identity (`dedupeKey`). Nothing here accepts free text from a client, a model or a webhook body: the parameters are limited
 * to order numbers, money amounts, catalog names and enum codes, and unknown keys are rejected, so personal data (names,
 * addresses, phone numbers, emails) and internal notes cannot be stored in a notification by construction.
 *
 * Event identity (the idempotency rule), per recipient: UNIQUE (userId, dedupeKey).
 *   NEW_ORDER                order:<orderId>:new
 *   ORDER_PLACED             order:<orderId>:placed
 *   ORDER_STATUS_CHANGED     order:<orderId>:status:<status>      (lower-case) one per status; a status is reached once per order
 *   PAYMENT_CONFIRMED        payment:<paymentId>:confirmed
 *   PAYMENT_FAILED           payment:<paymentId>:failed            one per payment ATTEMPT (a retry is a new payment)
 *   PAYMENT_CANCELLED        payment:<paymentId>:cancelled
 *   COD_COLLECTED            payment:<paymentId>:cod_collected
 *   REFUND_RECORDED          refund:<paymentRefundRecordId>:recorded   one per persisted refund record
 *   LOW_STOCK / OUT_OF_STOCK stock:<inventoryTransactionId>:low|out   the ledger entry that crossed the threshold
 *   RECONCILIATION_REQUIRED  case:<reconciliationCaseId>
 *   SUPPORT_MESSAGE_RECEIVED support:<supportMessageId>:received      one per persisted customer message (every administrator gets one)
 *   SUPPORT_REPLY_RECEIVED   support:<supportMessageId>:reply         one per persisted administrator reply
 *   SUPPORT_STATUS_CHANGED   support:<adminAuditEventId>:status       one per audited administrator status change (a conversation can be
 *                                                                     resolved, reopened and resolved again; each is its own event)
 * Support parameters hold ONLY enum codes: never the subject, the message text, a name or an email (see docs/customer-support.md).
 */

export class NotificationValidationError extends Error {
  constructor(readonly code: "INVALID_TYPE" | "INVALID_PARAMS" | "INVALID_RESOURCE" | "INVALID_RECIPIENT", detail: string) {
    super(`Invalid notification (${code}): ${detail}`);
    this.name = "NotificationValidationError";
  }
}

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (value: unknown): value is string => typeof value === "string" && UUID_PATTERN.test(value);

// ---- Parameter schemas -----------------------------------------------------------------------------------------------
const money = z.string().regex(/^\d{1,10}\.\d{2}$/);
const currency = z.string().regex(/^[A-Z]{3}$/);
const orderNumber = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{2,39}$/);
const safeText = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\p{Cc}]+$/u);
const orderRef = { orderNumber, amount: money, currency };

export const PARAM_SCHEMAS = {
  NEW_ORDER: z.strictObject({ ...orderRef }),
  ORDER_PLACED: z.strictObject({ ...orderRef, paymentMethod: z.enum(["COD", "ONLINE"]) }),
  ORDER_STATUS_CHANGED: z.strictObject({ orderNumber, status: z.enum(NOTIFIED_ORDER_STATUSES) }),
  PAYMENT_CONFIRMED: z.strictObject({ ...orderRef, orderConfirmed: z.boolean() }),
  PAYMENT_FAILED: z.strictObject({ ...orderRef }),
  PAYMENT_CANCELLED: z.strictObject({ orderNumber }),
  COD_COLLECTED: z.strictObject({ ...orderRef }),
  REFUND_RECORDED: z.strictObject({ ...orderRef, fullyRefunded: z.boolean() }),
  LOW_STOCK: z.strictObject({ productName: safeText(200), variantName: safeText(200), sku: safeText(64), stock: z.number().int().min(1).max(1_000_000), threshold: z.number().int().min(1).max(1_000_000) }),
  OUT_OF_STOCK: z.strictObject({ productName: safeText(200), variantName: safeText(200), sku: safeText(64) }),
  RECONCILIATION_REQUIRED: z.strictObject({ reason: z.enum(RECONCILIATION_NOTIFICATION_REASONS), orderNumber: orderNumber.optional() }),
  SUPPORT_MESSAGE_RECEIVED: z.strictObject({ category: z.enum(SUPPORT_CATEGORIES), isNew: z.boolean() }),
  SUPPORT_REPLY_RECEIVED: z.strictObject({}),
  SUPPORT_STATUS_CHANGED: z.strictObject({ status: z.enum(NOTIFIED_SUPPORT_STATUSES) }),
} as const satisfies Record<NotificationType, z.ZodType>;

export type NotificationParams<T extends NotificationType> = z.infer<(typeof PARAM_SCHEMAS)[T]>;
export type StoredNotificationParams = Record<string, string | number | boolean>;

// ---- Events ----------------------------------------------------------------------------------------------------------
type OrderFacts = { orderId: string; orderNumber: string; amount: string; currency: string };
type PaymentFacts = OrderFacts & { paymentId: string };

/** A business fact the server has already committed (or is committing in the same transaction). */
export type NotificationEvent =
  | ({ type: "NEW_ORDER" } & OrderFacts)
  | ({ type: "ORDER_PLACED"; paymentMethod: "COD" | "ONLINE" } & OrderFacts)
  | { type: "ORDER_STATUS_CHANGED"; orderId: string; orderNumber: string; status: (typeof NOTIFIED_ORDER_STATUSES)[number] }
  | ({ type: "PAYMENT_CONFIRMED"; orderConfirmed: boolean } & PaymentFacts)
  | ({ type: "PAYMENT_FAILED" } & PaymentFacts)
  | { type: "PAYMENT_CANCELLED"; orderId: string; paymentId: string; orderNumber: string }
  | ({ type: "COD_COLLECTED" } & PaymentFacts)
  | ({ type: "REFUND_RECORDED"; refundId: string; fullyRefunded: boolean } & OrderFacts)
  | { type: "LOW_STOCK"; variantId: string; ledgerId: string; productName: string; variantName: string; sku: string; stock: number; threshold: number }
  | { type: "OUT_OF_STOCK"; variantId: string; ledgerId: string; productName: string; variantName: string; sku: string }
  | { type: "RECONCILIATION_REQUIRED"; caseId: string; reason: (typeof RECONCILIATION_NOTIFICATION_REASONS)[number]; orderNumber?: string }
  | { type: "SUPPORT_MESSAGE_RECEIVED"; conversationId: string; messageId: string; category: SupportCategory; isNew: boolean }
  | { type: "SUPPORT_REPLY_RECEIVED"; conversationId: string; messageId: string }
  | { type: "SUPPORT_STATUS_CHANGED"; conversationId: string; auditEventId: string; status: (typeof NOTIFIED_SUPPORT_STATUSES)[number] };

export type NotificationDraft = {
  userId: string;
  audience: NotificationAudienceName;
  type: NotificationType;
  orderId: string | null;
  resourceType: "ORDER" | "PRODUCT_VARIANT" | "RECONCILIATION_CASE" | "SUPPORT_CONVERSATION";
  resourceId: string;
  dedupeKey: string;
  params: StoredNotificationParams;
  /** Optional categories a customer may switch off. Essential notifications are always delivered. */
  essential: boolean;
};

type Parts = Pick<NotificationDraft, "orderId" | "resourceType" | "resourceId" | "dedupeKey"> & { params: unknown };

function requireIds(...ids: string[]) {
  for (const id of ids) if (!isUuid(id)) throw new NotificationValidationError("INVALID_RESOURCE", "a resource reference is not a UUID");
}

/** Maps an event to its identity and raw parameters. Exhaustive: adding an event type without a case fails to compile. */
function partsOf(event: NotificationEvent): Parts {
  switch (event.type) {
    case "NEW_ORDER": requireIds(event.orderId); return { orderId: event.orderId, resourceType: "ORDER", resourceId: event.orderId, dedupeKey: `order:${event.orderId}:new`, params: { orderNumber: event.orderNumber, amount: event.amount, currency: event.currency } };
    case "ORDER_PLACED": requireIds(event.orderId); return { orderId: event.orderId, resourceType: "ORDER", resourceId: event.orderId, dedupeKey: `order:${event.orderId}:placed`, params: { orderNumber: event.orderNumber, amount: event.amount, currency: event.currency, paymentMethod: event.paymentMethod } };
    case "ORDER_STATUS_CHANGED": requireIds(event.orderId); return { orderId: event.orderId, resourceType: "ORDER", resourceId: event.orderId, dedupeKey: `order:${event.orderId}:status:${event.status}`, params: { orderNumber: event.orderNumber, status: event.status } };
    case "PAYMENT_CONFIRMED": requireIds(event.orderId, event.paymentId); return { orderId: event.orderId, resourceType: "ORDER", resourceId: event.orderId, dedupeKey: `payment:${event.paymentId}:confirmed`, params: { orderNumber: event.orderNumber, amount: event.amount, currency: event.currency, orderConfirmed: event.orderConfirmed } };
    case "PAYMENT_FAILED": requireIds(event.orderId, event.paymentId); return { orderId: event.orderId, resourceType: "ORDER", resourceId: event.orderId, dedupeKey: `payment:${event.paymentId}:failed`, params: { orderNumber: event.orderNumber, amount: event.amount, currency: event.currency } };
    case "PAYMENT_CANCELLED": requireIds(event.orderId, event.paymentId); return { orderId: event.orderId, resourceType: "ORDER", resourceId: event.orderId, dedupeKey: `payment:${event.paymentId}:cancelled`, params: { orderNumber: event.orderNumber } };
    case "COD_COLLECTED": requireIds(event.orderId, event.paymentId); return { orderId: event.orderId, resourceType: "ORDER", resourceId: event.orderId, dedupeKey: `payment:${event.paymentId}:cod_collected`, params: { orderNumber: event.orderNumber, amount: event.amount, currency: event.currency } };
    case "REFUND_RECORDED": requireIds(event.orderId, event.refundId); return { orderId: event.orderId, resourceType: "ORDER", resourceId: event.orderId, dedupeKey: `refund:${event.refundId}:recorded`, params: { orderNumber: event.orderNumber, amount: event.amount, currency: event.currency, fullyRefunded: event.fullyRefunded } };
    case "LOW_STOCK": requireIds(event.variantId, event.ledgerId); return { orderId: null, resourceType: "PRODUCT_VARIANT", resourceId: event.variantId, dedupeKey: `stock:${event.ledgerId}:low`, params: { productName: event.productName, variantName: event.variantName, sku: event.sku, stock: event.stock, threshold: event.threshold } };
    case "OUT_OF_STOCK": requireIds(event.variantId, event.ledgerId); return { orderId: null, resourceType: "PRODUCT_VARIANT", resourceId: event.variantId, dedupeKey: `stock:${event.ledgerId}:out`, params: { productName: event.productName, variantName: event.variantName, sku: event.sku } };
    case "RECONCILIATION_REQUIRED": requireIds(event.caseId); return { orderId: null, resourceType: "RECONCILIATION_CASE", resourceId: event.caseId, dedupeKey: `case:${event.caseId}`, params: { reason: event.reason, ...(event.orderNumber ? { orderNumber: event.orderNumber } : {}) } };
    case "SUPPORT_MESSAGE_RECEIVED": requireIds(event.conversationId, event.messageId); return { orderId: null, resourceType: "SUPPORT_CONVERSATION", resourceId: event.conversationId, dedupeKey: `support:${event.messageId}:received`, params: { category: event.category, isNew: event.isNew } };
    case "SUPPORT_REPLY_RECEIVED": requireIds(event.conversationId, event.messageId); return { orderId: null, resourceType: "SUPPORT_CONVERSATION", resourceId: event.conversationId, dedupeKey: `support:${event.messageId}:reply`, params: {} };
    case "SUPPORT_STATUS_CHANGED": requireIds(event.conversationId, event.auditEventId); return { orderId: null, resourceType: "SUPPORT_CONVERSATION", resourceId: event.conversationId, dedupeKey: `support:${event.auditEventId}:status`, params: { status: event.status } };
    default: { const never: never = event; throw new NotificationValidationError("INVALID_TYPE", String((never as { type?: unknown }).type)); }
  }
}

export const NOTIFICATION_AUDIENCE_OF: Record<NotificationType, NotificationAudienceName> = {
  NEW_ORDER: "ADMIN", LOW_STOCK: "ADMIN", OUT_OF_STOCK: "ADMIN", RECONCILIATION_REQUIRED: "ADMIN", SUPPORT_MESSAGE_RECEIVED: "ADMIN",
  ORDER_PLACED: "CUSTOMER", ORDER_STATUS_CHANGED: "CUSTOMER", PAYMENT_CONFIRMED: "CUSTOMER", PAYMENT_FAILED: "CUSTOMER",
  PAYMENT_CANCELLED: "CUSTOMER", COD_COLLECTED: "CUSTOMER", REFUND_RECORDED: "CUSTOMER",
  SUPPORT_REPLY_RECEIVED: "CUSTOMER", SUPPORT_STATUS_CHANGED: "CUSTOMER",
};

/**
 * Essential notifications cannot be switched off: everything about money, the cancellation of an order, and every support
 * notification (a customer must not miss a reply to their own request). Only the order-progress updates (placed, confirmed,
 * processing, shipped, delivered) are optional.
 */
export function isEssential(type: NotificationType, params: { status?: unknown }): boolean {
  if (NOTIFICATION_AUDIENCE_OF[type] === "ADMIN") return true;
  if (type === "ORDER_PLACED") return false;
  if (type === "ORDER_STATUS_CHANGED") return params.status === "CANCELLED";
  return true;
}

/** Builds the validated draft of one notification for one recipient. Throws `NotificationValidationError`; never returns partial data. */
export function buildNotificationDraft(recipientId: string, event: NotificationEvent): NotificationDraft {
  if (!isUuid(recipientId)) throw new NotificationValidationError("INVALID_RECIPIENT", "recipient is not a UUID");
  const type = (event as { type?: unknown }).type;
  if (typeof type !== "string" || !Object.hasOwn(PARAM_SCHEMAS, type)) throw new NotificationValidationError("INVALID_TYPE", String(type).slice(0, 40));
  const parts = partsOf(event);
  const parsed = PARAM_SCHEMAS[event.type].safeParse(parts.params);
  if (!parsed.success) throw new NotificationValidationError("INVALID_PARAMS", `${event.type}: ${parsed.error.issues.map((i) => i.path.join(".")).join(", ")}`);
  const params = parsed.data as StoredNotificationParams;
  return {
    userId: recipientId, audience: NOTIFICATION_AUDIENCE_OF[event.type], type: event.type,
    orderId: parts.orderId, resourceType: parts.resourceType, resourceId: parts.resourceId.toLowerCase(), dedupeKey: parts.dedupeKey.toLowerCase(),
    params, essential: isEssential(event.type, params),
  };
}

/** Parses stored parameters for rendering. Null when they do not match the type's schema (corrupt row or a newer type). */
export function parseStoredParams<T extends NotificationType>(type: T, params: unknown): NotificationParams<T> | null {
  if (typeof type !== "string" || !Object.hasOwn(PARAM_SCHEMAS, type)) return null;
  const parsed = PARAM_SCHEMAS[type].safeParse(params);
  return parsed.success ? (parsed.data as NotificationParams<T>) : null;
}

/** Stable JSON (sorted keys) used to compare the parameters of two notifications that share an event identity. */
export function canonicalParams(params: unknown): string {
  const sort = (value: unknown): unknown => Array.isArray(value) ? value.map(sort)
    : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, sort(v)])) : value;
  return JSON.stringify(sort(params));
}

// ---- Severity --------------------------------------------------------------------------------------------------------
export type NotificationSeverity = "info" | "success" | "warning" | "critical";

const CRITICAL_REASONS = new Set(["UNKNOWN_PAYMENT", "ALREADY_COLLECTED", "SECOND_COLLECTION", "SECOND_COLLECTION_RACE", "AMOUNT_MISMATCH", "CURRENCY_MISMATCH"]);

/** One severity scale, used the same way by every type: critical = money or stock is at risk now; warning = needs a look. */
export function notificationSeverity(type: NotificationType, params: Record<string, unknown>): NotificationSeverity {
  switch (type) {
    case "PAYMENT_CONFIRMED": case "COD_COLLECTED": return "success";
    case "ORDER_STATUS_CHANGED": return params.status === "DELIVERED" ? "success" : params.status === "CANCELLED" ? "warning" : "info";
    case "PAYMENT_FAILED": case "OUT_OF_STOCK": return "critical";
    case "PAYMENT_CANCELLED": case "LOW_STOCK": return "warning";
    case "SUPPORT_STATUS_CHANGED": return params.status === "RESOLVED" ? "success" : "info";
    case "RECONCILIATION_REQUIRED": return CRITICAL_REASONS.has(String(params.reason)) ? "critical" : "warning";
    default: return "info";
  }
}

// ---- Stock thresholds ------------------------------------------------------------------------------------------------
/** Variants at or below this quantity are "low". There was no threshold in the baseline; this is the documented default. */
export const LOW_STOCK_THRESHOLD = 5;

/**
 * The only stock changes that notify. A notification is a TRANSITION, not a state: it fires on the change that crosses the
 * line, so a variant that sits at 2 units does not alert again on every sale of a different variant, and one that is
 * restocked and runs low again alerts again (a new ledger entry is a new event).
 *   before > threshold and 0 < after <= threshold  ->  LOW
 *   before > 0 and after == 0                       ->  OUT   (also when jumping straight from above the threshold)
 */
export function stockCrossing(before: number, after: number, threshold: number = LOW_STOCK_THRESHOLD): "LOW" | "OUT" | null {
  if (!Number.isInteger(before) || !Number.isInteger(after) || before < 0 || after < 0) return null;
  if (before > 0 && after === 0) return "OUT";
  if (before > threshold && after > 0 && after <= threshold) return "LOW";
  return null;
}

export const ADMIN_TYPE_SET: ReadonlySet<string> = new Set(ADMIN_NOTIFICATION_TYPES);
