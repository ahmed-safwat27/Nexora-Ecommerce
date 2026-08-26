/**
 * Phase 7 admin notifications.
 *
 * Kept intentionally minimal: one notification type today (`NEW_ORDER`),
 * built here as a pure function so the exact title/message content is
 * covered by a unit test without touching the database. Callers persist
 * the returned rows with `createMany({ skipDuplicates: true })`, relying on
 * the `(userId, orderId, type)` unique constraint as the idempotency guard.
 */

export const NEW_ORDER_NOTIFICATION_TYPE = "NEW_ORDER" as const;

/** Recent notifications returned to the Admin bell per request. */
export const NOTIFICATION_RECENT_LIMIT = 10;

/** Polling interval for the Admin notification bell. */
export const NOTIFICATION_POLL_INTERVAL_MS = 30_000;

export type NewOrderNotificationInput = {
  orderId: string;
  orderNumber: string;
  totalPrice: string;
  currency: string;
};

export type NotificationRow = {
  userId: string;
  orderId: string;
  type: typeof NEW_ORDER_NOTIFICATION_TYPE;
  title: string;
  message: string;
};

/**
 * Builds the notification row for one Admin recipient. Deliberately omits
 * customer PII (name, address, phone) — only the order reference and total
 * are surfaced, which is enough context for an Admin to act on the order.
 */
export function buildNewOrderNotification(adminUserId: string, order: NewOrderNotificationInput): NotificationRow {
  return {
    userId: adminUserId,
    orderId: order.orderId,
    type: NEW_ORDER_NOTIFICATION_TYPE,
    title: "New order received",
    message: `Order ${order.orderNumber} · ${order.currency} ${order.totalPrice}`,
  };
}

const relativeTimeFormatter = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/** Short relative timestamp ("Just now", "5m ago" → "5 minutes ago") for the notification list. */
export function formatNotificationTime(isoDate: string, now: Date = new Date()): string {
  const diffMs = now.getTime() - new Date(isoDate).getTime();
  const diffMin = Math.round(diffMs / 60_000);
  if (diffMin < 1) return "Just now";
  if (diffMin < 60) return relativeTimeFormatter.format(-diffMin, "minute");
  const diffHour = Math.round(diffMin / 60);
  if (diffHour < 24) return relativeTimeFormatter.format(-diffHour, "hour");
  const diffDay = Math.round(diffHour / 24);
  return relativeTimeFormatter.format(-diffDay, "day");
}
