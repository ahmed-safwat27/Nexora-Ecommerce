-- Phase 7: Admin new-order notifications.
--
-- One row per (Admin, Order, NotificationType). The unique index on
-- ("userId", "orderId", "type") is the idempotency guard required by the
-- feature: repeated checkout retries, retried transactions, and repeated
-- notification-list polling can never create a second row for the same
-- admin/order/type combination — callers rely on `ON CONFLICT DO NOTHING`
-- semantics (Prisma's `createMany({ skipDuplicates: true })`) instead of
-- pre-checking for existence.
CREATE TYPE "NotificationType" AS ENUM ('NEW_ORDER');

CREATE TABLE "Notification" (
  "id"        UUID NOT NULL DEFAULT gen_random_uuid(),
  "userId"    UUID NOT NULL,
  "orderId"   UUID NOT NULL,
  "type"      "NotificationType" NOT NULL,
  "title"     TEXT NOT NULL,
  "message"   TEXT NOT NULL,
  "isRead"    BOOLEAN NOT NULL DEFAULT false,
  "readAt"    TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- Duplicate-prevention rule: Admin + Order + Notification Type.
CREATE UNIQUE INDEX "Notification_userId_orderId_type_key" ON "Notification"("userId", "orderId", "type");

-- Unread notifications per Admin, most-recent first (bell badge + list).
CREATE INDEX "Notification_userId_isRead_createdAt_idx" ON "Notification"("userId", "isRead", "createdAt");

-- Recent notifications per Admin regardless of read state.
CREATE INDEX "Notification_userId_createdAt_idx" ON "Notification"("userId", "createdAt");

-- Related-order lookup.
CREATE INDEX "Notification_orderId_idx" ON "Notification"("orderId");

ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
