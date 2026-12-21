-- Phase 6.1 (finding A): a durable identity for each refund-recording operation. ADDITIVE ONLY.
--
-- Problem: the Phase 6 refund form received a new random idempotency key on every server render, so a page reload or the
-- re-render that follows a successful save produced a NEW key for the same external refund. When the optional provider
-- refund reference was absent, nothing then stopped the same partial refund being recorded twice.
--
-- Design: the server issues the identity. An administrator opens an operation (one row); its id becomes the idempotency
-- key of the refund record, and the operation is consumed in the same transaction as that record. At most one operation
-- is open per payment. No existing table or column is changed and no existing row is touched.
--
-- Retention: rows are small and kept with the refund records they identify (foreign keys are RESTRICT).
-- Idempotency of this migration: it runs once (Prisma migration history); it uses no IF NOT EXISTS so a partial manual
--   application fails loudly instead of being skipped.
-- Concurrency: the application serializes open/consume on the Payment row lock that refund recording already takes, and the
--   partial unique index below is the database-level backstop.
-- Rollback (manual, only while no code from this phase is running): DROP TABLE "PaymentRefundOperation";
--   refund records and every Phase 6 table are unaffected because nothing references this table.

CREATE TABLE "PaymentRefundOperation" (
  "id"         UUID NOT NULL DEFAULT gen_random_uuid(),
  "paymentId"  UUID NOT NULL,
  "openedById" UUID NOT NULL,
  "openedAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "consumedAt" TIMESTAMP(3),
  CONSTRAINT "PaymentRefundOperation_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "PaymentRefundOperation_paymentId_openedAt_idx" ON "PaymentRefundOperation"("paymentId", "openedAt");

ALTER TABLE "PaymentRefundOperation" ADD CONSTRAINT "PaymentRefundOperation_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PaymentRefundOperation" ADD CONSTRAINT "PaymentRefundOperation_openedById_fkey" FOREIGN KEY ("openedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Rules Prisma cannot express (they must survive every later migration; see the note on the model in prisma/schema.prisma).

-- At most one OPEN operation per payment.
CREATE UNIQUE INDEX "PaymentRefundOperation_one_open_per_payment" ON "PaymentRefundOperation"("paymentId") WHERE "consumedAt" IS NULL;

-- An operation cannot be consumed before it was opened.
ALTER TABLE "PaymentRefundOperation" ADD CONSTRAINT "PaymentRefundOperation_consumed_after_opened_check" CHECK ("consumedAt" IS NULL OR "consumedAt" >= "openedAt");
