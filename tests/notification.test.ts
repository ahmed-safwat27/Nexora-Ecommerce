import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildNewOrderNotification, formatNotificationTime, NEW_ORDER_NOTIFICATION_TYPE } from "../lib/notifications";
import { notificationIdSchema } from "../lib/validators";

describe("buildNewOrderNotification", () => {
  const order = { orderId: "550e8400-e29b-41d4-a716-446655440000", orderNumber: "NX-ABC123", totalPrice: "199.00", currency: "EGP" };

  it("builds a notification row scoped to the given admin and order", () => {
    const row = buildNewOrderNotification("admin-1", order);
    assert.equal(row.userId, "admin-1");
    assert.equal(row.orderId, order.orderId);
    assert.equal(row.type, NEW_ORDER_NOTIFICATION_TYPE);
    assert.equal(row.title, "New order received");
  });

  it("surfaces the order number and total but no customer PII", () => {
    const row = buildNewOrderNotification("admin-1", order);
    assert.match(row.message, /NX-ABC123/);
    assert.match(row.message, /EGP/);
    assert.match(row.message, /199\.00/);
    assert.doesNotMatch(row.message, /@/); // no email leaked in
  });

  it("builds independent rows per admin for the same order (multi-admin fan-out)", () => {
    const rowA = buildNewOrderNotification("admin-1", order);
    const rowB = buildNewOrderNotification("admin-2", order);
    assert.notEqual(rowA.userId, rowB.userId);
    assert.equal(rowA.orderId, rowB.orderId);
    assert.equal(rowA.type, rowB.type);
  });
});

describe("formatNotificationTime", () => {
  const now = new Date("2026-08-22T12:00:00.000Z");

  it("reports very recent notifications as just now", () => {
    assert.equal(formatNotificationTime("2026-08-22T11:59:40.000Z", now), "Just now");
  });

  it("formats minutes and hours using relative units", () => {
    assert.equal(formatNotificationTime("2026-08-22T11:55:00.000Z", now), "5 minutes ago");
    assert.equal(formatNotificationTime("2026-08-22T09:00:00.000Z", now), "3 hours ago");
  });

  it("formats older notifications in days", () => {
    assert.equal(formatNotificationTime("2026-08-20T12:00:00.000Z", now), "2 days ago");
  });
});

describe("notificationIdSchema", () => {
  it("accepts UUIDs and rejects everything else", () => {
    assert.equal(notificationIdSchema.safeParse("550e8400-e29b-41d4-a716-446655440000").success, true);
    assert.equal(notificationIdSchema.safeParse("not-a-uuid").success, false);
    assert.equal(notificationIdSchema.safeParse(null).success, false);
  });
});
