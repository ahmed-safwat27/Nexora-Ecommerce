-- Phase 8 (Customer Support), step 1 of 2: new enum values.
--
-- Kept in a migration of its own on purpose (the same reason as 20261216090000_notification_types): PostgreSQL does not allow a
-- value added with ALTER TYPE ... ADD VALUE to be USED (in a CHECK constraint, an index predicate, a default or a data change)
-- in the transaction that added it. The next migration (20261217091000_support_customer_conversations) uses these values, so
-- they must already be committed.
--
-- Purely additive: existing rows and the existing values ('OPEN', 'CLOSED', the Phase 7 notification types) are untouched.
-- Enum values cannot be removed again without recreating the type; see "Rollback" in docs/customer-support.md.
--
-- Conversation lifecycle:  OPEN (existing), CLOSED (existing), WAITING_FOR_CUSTOMER, RESOLVED
-- Notification types:      SUPPORT_MESSAGE_RECEIVED (administrators), SUPPORT_REPLY_RECEIVED and SUPPORT_STATUS_CHANGED (customers)
-- Notification resource:   SUPPORT_CONVERSATION
ALTER TYPE "SupportConversationStatus" ADD VALUE IF NOT EXISTS 'WAITING_FOR_CUSTOMER';
ALTER TYPE "SupportConversationStatus" ADD VALUE IF NOT EXISTS 'RESOLVED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'SUPPORT_MESSAGE_RECEIVED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'SUPPORT_REPLY_RECEIVED';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'SUPPORT_STATUS_CHANGED';
ALTER TYPE "NotificationResourceType" ADD VALUE IF NOT EXISTS 'SUPPORT_CONVERSATION';
