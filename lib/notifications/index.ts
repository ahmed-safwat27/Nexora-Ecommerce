/**
 * Client-safe notification exports (Phase 7): constants, typed definitions, rendering. This barrel must never re-export the
 * server-only modules (`service`, `events`, `access`), which import the database. Server code imports those directly.
 */
export * from "./constants";
export * from "./definitions";
export * from "./render";
export { decodeCursor, encodeCursor, parsePageLimit, type NotificationCursor } from "./cursor";

// ---- Pre-Phase-7 compatibility ---------------------------------------------------------------------------------------
// `buildNewOrderNotification` is the original pure builder of the administrator NEW_ORDER row. It is kept unchanged because
// its unit test (tests/notification.test.ts) pins its exact output; Phase 7 writes through `buildNotificationDraft` instead.
import { NEW_ORDER_NOTIFICATION_TYPE as NEW_ORDER } from "./constants";

export type NewOrderNotificationInput = { orderId: string; orderNumber: string; totalPrice: string; currency: string };

export type NotificationRow = { userId: string; orderId: string; type: typeof NEW_ORDER; title: string; message: string };

/** Original pre-Phase-7 row builder. Deliberately omits customer PII; only the order reference and total. */
export function buildNewOrderNotification(adminUserId: string, order: NewOrderNotificationInput): NotificationRow {
  return { userId: adminUserId, orderId: order.orderId, type: NEW_ORDER, title: "New order received", message: `Order ${order.orderNumber} · ${order.currency} ${order.totalPrice}` };
}
