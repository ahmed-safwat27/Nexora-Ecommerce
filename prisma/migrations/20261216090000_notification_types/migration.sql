-- Phase 7 (Notifications), step 1 of 2: the new notification types.
--
-- Kept in a migration of its own on purpose. PostgreSQL does not allow a value added with ALTER TYPE ... ADD VALUE to be
-- USED (in a CHECK constraint, an index predicate, a default or a data change) in the same transaction that added it. The
-- next migration (20261216091000_notification_infrastructure) uses these values, so they must already be committed.
--
-- Purely additive: existing rows and the existing value 'NEW_ORDER' are untouched. Enum values cannot be removed again
-- without recreating the type; see "Rollback" in docs/notifications.md.
--
-- Customer types:  ORDER_PLACED, ORDER_STATUS_CHANGED, PAYMENT_CONFIRMED, PAYMENT_FAILED, PAYMENT_CANCELLED,
--                  COD_COLLECTED, REFUND_RECORDED
-- Admin types:     NEW_ORDER (existing), LOW_STOCK, OUT_OF_STOCK, RECONCILIATION_REQUIRED
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'ORDER_PLACED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'ORDER_STATUS_CHANGED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PAYMENT_CONFIRMED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PAYMENT_FAILED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'PAYMENT_CANCELLED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'COD_COLLECTED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'REFUND_RECORDED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'LOW_STOCK';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'OUT_OF_STOCK';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'RECONCILIATION_REQUIRED';
