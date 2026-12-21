-- Phase 8 (Customer Support), step 2 of 2: many conversations per customer, message sequence and read cursors, message
-- idempotency, append-only messages, and support notifications.
--
-- WHAT THE BASELINE COULD NOT EXPRESS
--   * "SupportConversation_customerId_key" made it ONE thread per customer: no subject, no category, no related order, and a
--     second topic had to be mixed into the first. That unique index is dropped; every existing row stays valid (it simply
--     becomes the customer's first conversation, with a NULL subject shown under a localized default title).
--   * Read state was two denormalized counters plus a flag per message (readAt), updated by UPDATE statements. Messages are
--     now append-only and each side has a READ CURSOR over a gapless per-conversation sequence number.
--   * A network retry could store a message twice. Every new message carries an author-scoped operation identity.
--
-- Additive for data: no row is deleted or rewritten except by the documented backfill below. The legacy columns
-- ("customerUnreadCount", "adminUnreadCount", "SupportMessage"."readAt") are kept, unused, so a rollback needs no data recovery.
-- Depends on 20261217090000_support_types (the new enum values must already be committed).

CREATE TYPE "SupportCategory" AS ENUM ('ORDER', 'PAYMENT', 'PRODUCT', 'DELIVERY', 'ACCOUNT', 'OTHER');

-- ---------------------------------------------------------------------------------------------------------------------
-- SupportConversation
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE "SupportConversation"
  ADD COLUMN "subject"            VARCHAR(120),
  ADD COLUMN "category"           "SupportCategory" NOT NULL DEFAULT 'OTHER',
  ADD COLUMN "relatedOrderId"     UUID,
  ADD COLUMN "messageSeq"         INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "lastCustomerSeq"    INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "lastAdminSeq"       INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "customerReadSeq"    INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "adminReadSeq"       INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "customerLastReadAt" TIMESTAMP(3),
  ADD COLUMN "adminLastReadAt"    TIMESTAMP(3);

-- A support request is never required to name an order; removing an order must never remove support history.
ALTER TABLE "SupportConversation" ADD CONSTRAINT "SupportConversation_relatedOrderId_fkey"
  FOREIGN KEY ("relatedOrderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------------------------------
-- SupportMessage: sequence, operation identity
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE "SupportMessage"
  ADD COLUMN "seq"            INTEGER,
  ADD COLUMN "idempotencyKey" UUID,
  ADD COLUMN "payloadHash"    CHAR(64);

-- BACKFILL 1: number every existing message 1..n inside its conversation, oldest first (createdAt, then id as a tie-break).
UPDATE "SupportMessage" AS m
SET "seq" = r.rn
FROM (
  SELECT "id", ROW_NUMBER() OVER (PARTITION BY "conversationId" ORDER BY "createdAt", "id") AS rn
  FROM "SupportMessage"
) AS r
WHERE r."id" = m."id";

-- BACKFILL 2: rebuild each conversation's cursors from the baseline's per-message read flags, preserving who had read what.
--   lastCustomerSeq / lastAdminSeq : highest seq written by each side
--   customerReadSeq                : just before the oldest unread ADMIN message, or messageSeq when none is unread
--   adminReadSeq                   : just before the oldest unread CUSTOMER message, or messageSeq when none is unread
UPDATE "SupportConversation" AS c
SET "messageSeq"         = s.max_seq,
    "lastCustomerSeq"    = s.last_customer,
    "lastAdminSeq"       = s.last_admin,
    "customerReadSeq"    = COALESCE(s.first_unread_admin - 1, s.max_seq),
    "adminReadSeq"       = COALESCE(s.first_unread_customer - 1, s.max_seq),
    "customerLastReadAt" = s.last_admin_read,
    "adminLastReadAt"    = s.last_customer_read
FROM (
  SELECT "conversationId",
         MAX("seq")                                                                 AS max_seq,
         COALESCE(MAX("seq") FILTER (WHERE "senderRole" = 'CUSTOMER'), 0)           AS last_customer,
         COALESCE(MAX("seq") FILTER (WHERE "senderRole" = 'ADMIN'), 0)              AS last_admin,
         MIN("seq") FILTER (WHERE "senderRole" = 'ADMIN'    AND "readAt" IS NULL)   AS first_unread_admin,
         MIN("seq") FILTER (WHERE "senderRole" = 'CUSTOMER' AND "readAt" IS NULL)   AS first_unread_customer,
         MAX("readAt") FILTER (WHERE "senderRole" = 'ADMIN')                        AS last_admin_read,
         MAX("readAt") FILTER (WHERE "senderRole" = 'CUSTOMER')                     AS last_customer_read
  FROM "SupportMessage"
  GROUP BY "conversationId"
) AS s
WHERE s."conversationId" = c."id";

-- Stop (rolling the whole migration back) rather than guess if anything is left inconsistent.
DO $$
DECLARE missing integer;
BEGIN
  SELECT count(*) INTO missing FROM "SupportMessage" WHERE "seq" IS NULL;
  IF missing > 0 THEN RAISE EXCEPTION 'Phase 8 support backfill left % message(s) without a sequence number', missing; END IF;
END $$;

ALTER TABLE "SupportMessage" ALTER COLUMN "seq" SET NOT NULL;

-- ---------------------------------------------------------------------------------------------------------------------
-- Indexes
-- ---------------------------------------------------------------------------------------------------------------------
-- Many conversations per customer: the unique index goes, a keyset-list index replaces it.
DROP INDEX "SupportConversation_customerId_key";
CREATE INDEX "SupportConversation_customerId_lastMessageAt_id_idx" ON "SupportConversation"("customerId", "lastMessageAt" DESC, "id" DESC);

-- The baseline's counter index served the denormalized counters, which are no longer maintained. Replaced by the partial
-- unread indexes below (raw SQL only: Prisma cannot declare a partial index on a column comparison; a later
-- `prisma migrate dev` diff must not drop them).
DROP INDEX "SupportConversation_adminUnreadCount_lastMessageAt_idx";
CREATE INDEX "SupportConversation_admin_unread_idx" ON "SupportConversation"("lastMessageAt" DESC, "id" DESC) WHERE "lastCustomerSeq" > "adminReadSeq";
CREATE INDEX "SupportConversation_customer_unread_idx" ON "SupportConversation"("customerId") WHERE "lastAdminSeq" > "customerReadSeq";

-- The unfiltered administrator inbox (the default view) pages by latest activity across every conversation. Measured at 100,000
-- conversations without this index: a parallel sequential scan plus a top-N sort (about 22 ms, growing with the table). With it
-- the page is an index range scan. The status-filtered views are served by the baseline (status, lastMessageAt) index.
CREATE INDEX "SupportConversation_lastMessageAt_id_idx" ON "SupportConversation"("lastMessageAt" DESC, "id" DESC);

-- Position inside a conversation: stable ordering and cursor paging of the timeline.
CREATE UNIQUE INDEX "SupportMessage_conversationId_seq_key" ON "SupportMessage"("conversationId", "seq");
-- One message per (author, operation identity). NULL identities (pre-Phase-8 rows) never collide.
CREATE UNIQUE INDEX "SupportMessage_senderId_idempotencyKey_key" ON "SupportMessage"("senderId", "idempotencyKey");

-- ---------------------------------------------------------------------------------------------------------------------
-- Database-level backstops (the application validates everything first; these make the rules impossible to bypass)
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE "SupportConversation" ADD CONSTRAINT "SupportConversation_subject_check"
  CHECK ("subject" IS NULL OR char_length(btrim("subject")) BETWEEN 1 AND 120);

-- A cursor can never point past the last message, and sequences never go negative.
ALTER TABLE "SupportConversation" ADD CONSTRAINT "SupportConversation_seq_check" CHECK (
  "messageSeq" >= 0
  AND "lastCustomerSeq" BETWEEN 0 AND "messageSeq" AND "lastAdminSeq" BETWEEN 0 AND "messageSeq"
  AND "customerReadSeq" BETWEEN 0 AND "messageSeq" AND "adminReadSeq" BETWEEN 0 AND "messageSeq"
);

ALTER TABLE "SupportMessage" ADD CONSTRAINT "SupportMessage_content_not_blank_check" CHECK (char_length(btrim("content")) > 0);
ALTER TABLE "SupportMessage" ADD CONSTRAINT "SupportMessage_seq_positive_check" CHECK ("seq" >= 1);
-- An operation identity always comes with the hash that binds it to its content.
ALTER TABLE "SupportMessage" ADD CONSTRAINT "SupportMessage_idempotency_pair_check" CHECK (("idempotencyKey" IS NULL) = ("payloadHash" IS NULL));

-- Messages are customer communications and append-only: once stored, the text, author, role, time, position, conversation and
-- operation identity can never change (no silent edit by a customer, an administrator or a script). The legacy "readAt" flag
-- is deliberately not covered. Deleting is governed by the retention policy (docs/customer-support.md), not by this trigger.
CREATE FUNCTION "support_message_append_only"() RETURNS trigger AS $$
BEGIN
  IF NEW."content" IS DISTINCT FROM OLD."content"
     OR NEW."senderId" IS DISTINCT FROM OLD."senderId"
     OR NEW."senderRole" IS DISTINCT FROM OLD."senderRole"
     OR NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
     OR NEW."conversationId" IS DISTINCT FROM OLD."conversationId"
     OR NEW."seq" IS DISTINCT FROM OLD."seq"
     OR NEW."idempotencyKey" IS DISTINCT FROM OLD."idempotencyKey"
     OR NEW."payloadHash" IS DISTINCT FROM OLD."payloadHash" THEN
    RAISE EXCEPTION 'SupportMessage rows are append-only' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER "SupportMessage_append_only" BEFORE UPDATE ON "SupportMessage" FOR EACH ROW EXECUTE FUNCTION "support_message_append_only"();

-- ---------------------------------------------------------------------------------------------------------------------
-- Notifications: admit the three support types (replaces the Phase 7 checks; everything else in them is unchanged)
-- ---------------------------------------------------------------------------------------------------------------------
ALTER TABLE "Notification" DROP CONSTRAINT "Notification_audience_type_check";
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_audience_type_check" CHECK (
  ("audience" = 'ADMIN' AND "type" IN ('NEW_ORDER', 'LOW_STOCK', 'OUT_OF_STOCK', 'RECONCILIATION_REQUIRED', 'SUPPORT_MESSAGE_RECEIVED'))
  OR ("audience" = 'CUSTOMER' AND "type" IN ('ORDER_PLACED', 'ORDER_STATUS_CHANGED', 'PAYMENT_CONFIRMED', 'PAYMENT_FAILED', 'PAYMENT_CANCELLED', 'COD_COLLECTED', 'REFUND_RECORDED', 'SUPPORT_REPLY_RECEIVED', 'SUPPORT_STATUS_CHANGED'))
);

ALTER TABLE "Notification" DROP CONSTRAINT "Notification_resource_check";
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_resource_check" CHECK (
  (
    ("type" IN ('NEW_ORDER', 'ORDER_PLACED', 'ORDER_STATUS_CHANGED', 'PAYMENT_CONFIRMED', 'PAYMENT_FAILED', 'PAYMENT_CANCELLED', 'COD_COLLECTED', 'REFUND_RECORDED') AND "resourceType" = 'ORDER' AND "orderId" IS NOT NULL AND "resourceId" = "orderId")
    OR ("type" IN ('LOW_STOCK', 'OUT_OF_STOCK') AND "resourceType" = 'PRODUCT_VARIANT')
    OR ("type" = 'RECONCILIATION_REQUIRED' AND "resourceType" = 'RECONCILIATION_CASE')
    -- Phase 8: a support notification points at the conversation and is not tied to an order (so an order's cleanup never removes it).
    OR ("type" IN ('SUPPORT_MESSAGE_RECEIVED', 'SUPPORT_REPLY_RECEIVED', 'SUPPORT_STATUS_CHANGED') AND "resourceType" = 'SUPPORT_CONVERSATION' AND "orderId" IS NULL)
  )
);
