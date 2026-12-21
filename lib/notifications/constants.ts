/**
 * Notification constants (Phase 7). Client-safe: no database, no server-only imports.
 */

export const NOTIFICATION_AUDIENCES = ["CUSTOMER", "ADMIN"] as const;
export type NotificationAudienceName = (typeof NOTIFICATION_AUDIENCES)[number];

/** Types delivered to customers. Must match `Notification_audience_type_check` in the database. */
export const CUSTOMER_NOTIFICATION_TYPES = [
  "ORDER_PLACED", "ORDER_STATUS_CHANGED", "PAYMENT_CONFIRMED", "PAYMENT_FAILED", "PAYMENT_CANCELLED", "COD_COLLECTED", "REFUND_RECORDED",
  // Phase 8 (Customer Support)
  "SUPPORT_REPLY_RECEIVED", "SUPPORT_STATUS_CHANGED",
] as const;
/** Types delivered to administrators. Must match `Notification_audience_type_check` in the database. */
export const ADMIN_NOTIFICATION_TYPES = ["NEW_ORDER", "LOW_STOCK", "OUT_OF_STOCK", "RECONCILIATION_REQUIRED", "SUPPORT_MESSAGE_RECEIVED"] as const;
export const NOTIFICATION_TYPES = [...ADMIN_NOTIFICATION_TYPES, ...CUSTOMER_NOTIFICATION_TYPES] as const;

export const NEW_ORDER_NOTIFICATION_TYPE = "NEW_ORDER" as const;

/** Statuses of an order that are announced to the customer. PENDING is never a target of a transition. */
export const NOTIFIED_ORDER_STATUSES = ["CONFIRMED", "PROCESSING", "SHIPPED", "DELIVERED", "CANCELLED"] as const;
export type NotifiedOrderStatus = (typeof NOTIFIED_ORDER_STATUSES)[number];

/** Support statuses an administrator action announces to the customer (Phase 8): reopened, resolved, closed. */
export const NOTIFIED_SUPPORT_STATUSES = ["OPEN", "RESOLVED", "CLOSED"] as const;

/** Reasons a payment event becomes a reconciliation case. Mirrors the `ReconciliationReason` database enum. */
export const RECONCILIATION_NOTIFICATION_REASONS = [
  "UNKNOWN_PAYMENT", "REFUND_REPORTED", "INTEGRATION_MISMATCH", "CHILD_TRANSACTION", "TRANSITION_NOT_ALLOWED",
  "ALREADY_COLLECTED", "SECOND_COLLECTION", "SECOND_COLLECTION_RACE", "AMOUNT_MISMATCH", "CURRENCY_MISMATCH",
] as const;
export type ReconciliationNotificationReason = (typeof RECONCILIATION_NOTIFICATION_REASONS)[number];

// ---- Reading ---------------------------------------------------------------------------------------------------------
/** Items in the bell dropdown. */
export const NOTIFICATION_RECENT_LIMIT = 10;
/** Default and maximum page size of the list endpoints and pages. No endpoint returns an unbounded list. */
export const NOTIFICATION_PAGE_SIZE = 20;
export const NOTIFICATION_MAX_PAGE_SIZE = 30;
/** The badge never needs more than this: the unread count is computed over at most this many rows, then shown as "99+". */
export const UNREAD_COUNT_CAP = 100;
/**
 * The badge polls the (cheap, indexed) unread count only, never the list, and only while the tab is visible.
 * Kept long on purpose: Nexora is a single-instance modular monolith without a push channel.
 */
export const NOTIFICATION_POLL_INTERVAL_MS = 60_000;

// ---- Writing ---------------------------------------------------------------------------------------------------------
/**
 * Upper bound on administrator recipients of one event. All administrators share the single `ADMIN` role (there is no user
 * assignment or RBAC to route by), so an administrator event is a shared inbox: one row per administrator, each with its own
 * read state. The bound keeps one event from producing an unbounded number of rows.
 */
export const MAX_ADMIN_RECIPIENTS = 100;

// ---- Retention (proposal; see docs/notifications.md; nothing runs it until an operator schedules the purge script) ------
export const NOTIFICATION_RETENTION_DAYS = {
  customerRead: 90,
  customerUnread: 180,
  adminRead: 30,
  adminUnread: 90,
} as const;
export const NOTIFICATION_PURGE_BATCH_SIZE = 1000;
