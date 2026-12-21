-- Phase 8 (Customer Support) -> Phase 7 schema ROLLBACK.
--
-- Run ONLY with the application stopped, against the database that the two Phase 8 migrations were applied to:
--     psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/phase8-support-rollback.sql
-- Everything runs in ONE transaction: it either completes or changes nothing.
--
-- What it restores: the Phase 7 shape of SupportConversation / SupportMessage / Notification (one conversation per customer, the
-- OPEN/CLOSED model, per-message read flags, the Phase 7 notification checks).
-- What it deliberately does NOT undo:
--   * the added enum VALUES (WAITING_FOR_CUSTOMER, RESOLVED, the three SUPPORT_* notification types, SUPPORT_CONVERSATION).
--     PostgreSQL cannot drop an enum value without rebuilding the type; the Phase 7 code never reads them and re-applying
--     migration 20261217090000 later is safe (ADD VALUE IF NOT EXISTS).
-- What it loses (by necessity):
--   * support NOTIFICATIONS (the Phase 7 checks do not admit those types, so those rows are deleted);
--   * the subject, category and related order of each conversation, and the idempotency identities (the columns are dropped);
--   * RESOLVED is mapped to CLOSED and WAITING_FOR_CUSTOMER to OPEN, because Phase 7 only knows OPEN and CLOSED.
--   Messages themselves are never deleted or edited.
--
-- It REFUSES to run when any customer has more than one conversation: Phase 7 allows exactly one per customer, and choosing
-- which conversation to merge or discard is a business decision this script will not make. See docs/customer-support.md section 13.

BEGIN;

DO $$
DECLARE n integer;
BEGIN
  SELECT count(*) INTO n FROM (SELECT "customerId" FROM "SupportConversation" GROUP BY "customerId" HAVING count(*) > 1) AS d;
  IF n > 0 THEN
    RAISE EXCEPTION 'Rollback blocked: % customer(s) have more than one support conversation, which the Phase 7 schema cannot hold. Export or merge them first (docs/customer-support.md section 13).', n;
  END IF;
END $$;

-- 1. Support notifications: the Phase 7 checks reject them, so they must go before the checks are restored.
DELETE FROM "Notification" WHERE "type" IN ('SUPPORT_MESSAGE_RECEIVED', 'SUPPORT_REPLY_RECEIVED', 'SUPPORT_STATUS_CHANGED');

ALTER TABLE "Notification" DROP CONSTRAINT "Notification_audience_type_check";
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_audience_type_check" CHECK (
  ("audience" = 'ADMIN' AND "type" IN ('NEW_ORDER', 'LOW_STOCK', 'OUT_OF_STOCK', 'RECONCILIATION_REQUIRED'))
  OR ("audience" = 'CUSTOMER' AND "type" IN ('ORDER_PLACED', 'ORDER_STATUS_CHANGED', 'PAYMENT_CONFIRMED', 'PAYMENT_FAILED', 'PAYMENT_CANCELLED', 'COD_COLLECTED', 'REFUND_RECORDED'))
);
ALTER TABLE "Notification" DROP CONSTRAINT "Notification_resource_check";
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_resource_check" CHECK (
  (
    ("type" IN ('NEW_ORDER', 'ORDER_PLACED', 'ORDER_STATUS_CHANGED', 'PAYMENT_CONFIRMED', 'PAYMENT_FAILED', 'PAYMENT_CANCELLED', 'COD_COLLECTED', 'REFUND_RECORDED') AND "resourceType" = 'ORDER' AND "orderId" IS NOT NULL AND "resourceId" = "orderId")
    OR ("type" IN ('LOW_STOCK', 'OUT_OF_STOCK') AND "resourceType" = 'PRODUCT_VARIANT')
    OR ("type" = 'RECONCILIATION_REQUIRED' AND "resourceType" = 'RECONCILIATION_CASE')
  )
);

-- 2. Statuses the Phase 7 code does not know.
UPDATE "SupportConversation" SET "status" = 'CLOSED' WHERE "status" = 'RESOLVED';
UPDATE "SupportConversation" SET "status" = 'OPEN' WHERE "status" = 'WAITING_FOR_CUSTOMER';

-- 3. Rebuild the legacy unread counters and per-message read flags from the cursors (Phase 8 stopped maintaining them).
UPDATE "SupportConversation" AS c
SET "customerUnreadCount" = (SELECT count(*) FROM "SupportMessage" m WHERE m."conversationId" = c."id" AND m."senderRole" = 'ADMIN'    AND m."seq" > c."customerReadSeq"),
    "adminUnreadCount"    = (SELECT count(*) FROM "SupportMessage" m WHERE m."conversationId" = c."id" AND m."senderRole" = 'CUSTOMER' AND m."seq" > c."adminReadSeq");
-- (the append-only trigger deliberately leaves "readAt" updatable)
UPDATE "SupportMessage" AS m SET "readAt" = COALESCE(c."customerLastReadAt", now())
FROM "SupportConversation" AS c WHERE m."conversationId" = c."id" AND m."senderRole" = 'ADMIN'    AND m."readAt" IS NULL AND m."seq" <= c."customerReadSeq";
UPDATE "SupportMessage" AS m SET "readAt" = COALESCE(c."adminLastReadAt", now())
FROM "SupportConversation" AS c WHERE m."conversationId" = c."id" AND m."senderRole" = 'CUSTOMER' AND m."readAt" IS NULL AND m."seq" <= c."adminReadSeq";

-- 4. Remove the Phase 8 objects, newest dependency first.
DROP TRIGGER "SupportMessage_append_only" ON "SupportMessage";
DROP FUNCTION "support_message_append_only"();

ALTER TABLE "SupportMessage" DROP CONSTRAINT "SupportMessage_content_not_blank_check";
ALTER TABLE "SupportMessage" DROP CONSTRAINT "SupportMessage_seq_positive_check";
ALTER TABLE "SupportMessage" DROP CONSTRAINT "SupportMessage_idempotency_pair_check";
ALTER TABLE "SupportConversation" DROP CONSTRAINT "SupportConversation_subject_check";
ALTER TABLE "SupportConversation" DROP CONSTRAINT "SupportConversation_seq_check";
ALTER TABLE "SupportConversation" DROP CONSTRAINT "SupportConversation_relatedOrderId_fkey";

DROP INDEX "SupportMessage_senderId_idempotencyKey_key";
DROP INDEX "SupportMessage_conversationId_seq_key";
DROP INDEX "SupportConversation_lastMessageAt_id_idx";
DROP INDEX "SupportConversation_customer_unread_idx";
DROP INDEX "SupportConversation_admin_unread_idx";
DROP INDEX "SupportConversation_customerId_lastMessageAt_id_idx";

ALTER TABLE "SupportMessage" DROP COLUMN "payloadHash", DROP COLUMN "idempotencyKey", DROP COLUMN "seq";
ALTER TABLE "SupportConversation"
  DROP COLUMN "adminLastReadAt", DROP COLUMN "customerLastReadAt", DROP COLUMN "adminReadSeq", DROP COLUMN "customerReadSeq",
  DROP COLUMN "lastAdminSeq", DROP COLUMN "lastCustomerSeq", DROP COLUMN "messageSeq", DROP COLUMN "relatedOrderId",
  DROP COLUMN "category", DROP COLUMN "subject";
DROP TYPE "SupportCategory";

-- 5. The Phase 7 indexes (one conversation per customer; the counter index).
CREATE UNIQUE INDEX "SupportConversation_customerId_key" ON "SupportConversation"("customerId");
CREATE INDEX "SupportConversation_adminUnreadCount_lastMessageAt_idx" ON "SupportConversation"("adminUnreadCount", "lastMessageAt");

-- 6. Forget the migrations, so an older deployment's `prisma migrate deploy` sees a history that matches its own folder.
DO $$
BEGIN
  IF to_regclass('"_prisma_migrations"') IS NOT NULL THEN
    DELETE FROM "_prisma_migrations" WHERE "migration_name" IN ('20261217091000_support_customer_conversations', '20261217090000_support_types');
  END IF;
END $$;

COMMIT;
