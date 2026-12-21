-- Phase 7 (Notifications), step 2 of 2: audience separation, event identity, typed parameters and preferences.
--
-- WHY A SCHEMA CHANGE IS NEEDED (what the Phase 6 table could not express):
--   * It had no audience, so a customer notification could not be told apart from an administrator one. An administrator can
--     also be a customer, so the recipient id alone is not enough.
--   * "orderId" was NOT NULL, but stock and reconciliation notifications have no order.
--   * Its only idempotency rule was UNIQUE (userId, orderId, type): one row per order and type. That is wrong for events that
--     legitimately repeat for one order (a second failed payment attempt, a second partial refund) and for stock alerts.
--   * It stored only rendered English text. Phase 7 stores the event type and its typed parameters and renders them in the
--     recipient's language when read; "title" and "message" stay as a canonical English snapshot (NOT NULL, unchanged).
--
-- Additive for data: nothing is deleted. Every existing row is backfilled (they are all administrator NEW_ORDER rows).
-- Replaced on purpose: the unique index on (userId, orderId, type) and the two Phase 6 secondary indexes (see below).
-- Depends on 20261216090000_notification_types (the new enum values must already be committed).

CREATE TYPE "NotificationAudience" AS ENUM ('CUSTOMER', 'ADMIN');
CREATE TYPE "NotificationResourceType" AS ENUM ('ORDER', 'PRODUCT_VARIANT', 'RECONCILIATION_CASE');

ALTER TABLE "Notification"
  ADD COLUMN "audience"     "NotificationAudience",
  ADD COLUMN "resourceType" "NotificationResourceType",
  ADD COLUMN "resourceId"   UUID,
  ADD COLUMN "dedupeKey"    TEXT,
  ADD COLUMN "params"       JSONB NOT NULL DEFAULT '{}'::jsonb;

-- Stock and reconciliation notifications are not about an order.
ALTER TABLE "Notification" ALTER COLUMN "orderId" DROP NOT NULL;

-- Backfill. Before Phase 7 the only notification was the administrator NEW_ORDER row, with a stable identity
-- (administrator, order, type); that identity becomes the event key, and the parameters are rebuilt from the order itself so
-- old rows render in both languages like new ones.
UPDATE "Notification" AS n
SET "audience"     = 'ADMIN',
    "resourceType" = 'ORDER',
    "resourceId"   = n."orderId",
    "dedupeKey"    = 'order:' || n."orderId"::text || ':new',
    "params"       = jsonb_build_object('orderNumber', o."orderNumber", 'amount', o."totalPrice"::text, 'currency', o."currency")
FROM "Order" AS o
WHERE o."id" = n."orderId";

-- Every row must have been backfilled; stop here (rolling the whole migration back) rather than guess.
DO $$
DECLARE missing integer;
BEGIN
  SELECT count(*) INTO missing FROM "Notification" WHERE "audience" IS NULL OR "resourceType" IS NULL OR "resourceId" IS NULL OR "dedupeKey" IS NULL;
  IF missing > 0 THEN
    RAISE EXCEPTION 'Phase 7 notification backfill left % row(s) without an audience, resource or event key', missing;
  END IF;
END $$;

ALTER TABLE "Notification"
  ALTER COLUMN "audience"     SET NOT NULL,
  ALTER COLUMN "resourceType" SET NOT NULL,
  ALTER COLUMN "resourceId"   SET NOT NULL,
  ALTER COLUMN "dedupeKey"    SET NOT NULL;

-- Idempotency: ONE notification per recipient per event. The event key is derived on the server from the committed business
-- event (an order id and status, a payment id, a refund record id, a stock ledger entry id, a reconciliation case id); it is
-- never random and never client-supplied. Writers use INSERT ... ON CONFLICT DO NOTHING against this index.
DROP INDEX "Notification_userId_orderId_type_key";
CREATE UNIQUE INDEX "Notification_userId_dedupeKey_key" ON "Notification"("userId", "dedupeKey");

-- Reads. The list is keyset-paginated on (createdAt, id) for one recipient and audience; the unread badge counts a small
-- partial index. These replace the two Phase 6 indexes, which neither carry the audience nor a stable tie-breaker.
DROP INDEX "Notification_userId_isRead_createdAt_idx";
DROP INDEX "Notification_userId_createdAt_idx";
CREATE INDEX "Notification_userId_audience_createdAt_id_idx" ON "Notification"("userId", "audience", "createdAt" DESC, "id" DESC);
-- Partial index, raw SQL only (Prisma cannot declare it; a later `prisma migrate dev` diff must not drop it).
CREATE INDEX "Notification_unread_idx" ON "Notification"("userId", "audience") WHERE "isRead" = false;
-- Retention purge scans by age.
CREATE INDEX "Notification_createdAt_idx" ON "Notification"("createdAt");

-- Database-level backstops. The application validates every notification with a typed schema before writing; these make the
-- same rules impossible to violate even from a script or a future code path.
-- 1) An audience only holds its own types: a customer can never be given an administrator type, and the reverse.
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_audience_type_check" CHECK (
  ("audience" = 'ADMIN' AND "type" IN ('NEW_ORDER', 'LOW_STOCK', 'OUT_OF_STOCK', 'RECONCILIATION_REQUIRED'))
  OR ("audience" = 'CUSTOMER' AND "type" IN ('ORDER_PLACED', 'ORDER_STATUS_CHANGED', 'PAYMENT_CONFIRMED', 'PAYMENT_FAILED', 'PAYMENT_CANCELLED', 'COD_COLLECTED', 'REFUND_RECORDED'))
);
-- 2) Each type points at one kind of resource, and an order resource is the order the row belongs to.
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_resource_check" CHECK (
  (
    ("type" IN ('NEW_ORDER', 'ORDER_PLACED', 'ORDER_STATUS_CHANGED', 'PAYMENT_CONFIRMED', 'PAYMENT_FAILED', 'PAYMENT_CANCELLED', 'COD_COLLECTED', 'REFUND_RECORDED') AND "resourceType" = 'ORDER' AND "orderId" IS NOT NULL AND "resourceId" = "orderId")
    OR ("type" IN ('LOW_STOCK', 'OUT_OF_STOCK') AND "resourceType" = 'PRODUCT_VARIANT')
    OR ("type" = 'RECONCILIATION_REQUIRED' AND "resourceType" = 'RECONCILIATION_CASE')
  )
);
-- 3) The event key is a bounded, plain identifier and the parameters are a JSON object.
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_dedupe_key_check" CHECK (char_length("dedupeKey") BETWEEN 3 AND 200 AND "dedupeKey" ~ '^[A-Za-z0-9:_.-]+$');
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_params_object_check" CHECK (jsonb_typeof("params") = 'object' AND pg_column_size("params") <= 2048);

-- Customer preferences (minimal): one optional category. Essential notifications (payments, refunds, cancellations) have no
-- switch. A missing row means "all on", so no backfill is needed.
CREATE TABLE "NotificationPreference" (
  "userId"       UUID NOT NULL,
  "orderUpdates" BOOLEAN NOT NULL DEFAULT true,
  "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"    TIMESTAMP(3) NOT NULL,
  CONSTRAINT "NotificationPreference_pkey" PRIMARY KEY ("userId")
);
ALTER TABLE "NotificationPreference" ADD CONSTRAINT "NotificationPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
