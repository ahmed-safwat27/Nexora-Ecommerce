-- Phase 6 (Admin Core): durable payment reconciliation cases and verified refund records.
--
-- ADDITIVE ONLY: two enums for the case, one for the reason, two new tables, their indexes and foreign keys.
-- No existing table, column, index or constraint is changed, and none of the 16 earlier migrations is touched.
--
-- Why new tables (see docs/payment-reconciliation.md):
--   * "PaymentEvent" requires a Payment, so it cannot hold an authenticated event that matched no payment.
--   * "AdminAuditEvent" requires an administrator actor, so it cannot hold a case the system detected.
--   * Nothing stores a refunded amount; Paymob's unsigned `refunded_amount_cents` must never be one.
--
-- Idempotency
--   * "PaymentReconciliationCase_dedupeKey_key": `<provider>:<reason>:<providerEventId>` is unique, so a redelivered
--     callback (or two concurrent deliveries) can never open a second case. The application inserts with
--     ON CONFLICT DO NOTHING.
--   * "PaymentRefundRecord_idempotencyKey_key": one client retry can never record a refund twice.
--   * "PaymentRefundRecord_provider_providerRefundReference_key": one provider refund reference is recorded once.
--
-- Concurrency: refund recording locks the Payment row (SELECT ... FOR UPDATE) before it sums the recorded refunds, so
-- two requests competing for the remaining refundable amount are serialized; see lib/payments/refunds.ts.
--
-- Retention: both tables are financial records. There is no delete path in the application and every foreign key to
-- them is RESTRICT, so a payment, user or case that has refund records cannot be removed.
--
-- Rollback (manual, only valid while the tables hold no data an operator needs): DROP TABLE "PaymentRefundRecord";
-- DROP TABLE "PaymentReconciliationCase"; DROP TYPE "ReconciliationReason"; DROP TYPE "ReconciliationCaseStatus";
-- The Phase 5.1 code does not read either table; the Phase 6 code requires them.

CREATE TYPE "ReconciliationCaseStatus" AS ENUM ('OPEN', 'UNDER_REVIEW', 'RESOLVED', 'DISMISSED');

CREATE TYPE "ReconciliationReason" AS ENUM (
  'UNKNOWN_PAYMENT',
  'REFUND_REPORTED',
  'INTEGRATION_MISMATCH',
  'CHILD_TRANSACTION',
  'TRANSITION_NOT_ALLOWED',
  'ALREADY_COLLECTED',
  'SECOND_COLLECTION',
  'SECOND_COLLECTION_RACE',
  'AMOUNT_MISMATCH',
  'CURRENCY_MISMATCH'
);

CREATE TABLE "PaymentReconciliationCase" (
  "id"                     UUID NOT NULL DEFAULT gen_random_uuid(),
  "dedupeKey"              TEXT NOT NULL,
  "provider"               "PaymentProvider" NOT NULL,
  "reason"                 "ReconciliationReason" NOT NULL,
  "status"                 "ReconciliationCaseStatus" NOT NULL DEFAULT 'OPEN',
  "eventType"              TEXT NOT NULL,
  "eventStatus"            TEXT,
  "providerPaymentId"      TEXT,
  "providerEventId"        TEXT NOT NULL,
  "paymentId"              UUID,
  "paymentStatusAtCapture" "PaymentStatus",
  "signedAmount"           DECIMAL(12,2),
  "currency"               VARCHAR(3),
  "linkedManually"         BOOLEAN NOT NULL DEFAULT false,
  "linkedById"             UUID,
  "linkedAt"               TIMESTAMP(3),
  "linkNote"               TEXT,
  "reviewedById"           UUID,
  "reviewedAt"             TIMESTAMP(3),
  "resolvedById"           UUID,
  "resolvedAt"             TIMESTAMP(3),
  "resolutionNote"         TEXT,
  "createdAt"              TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"              TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PaymentReconciliationCase_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PaymentRefundRecord" (
  "id"                      UUID NOT NULL DEFAULT gen_random_uuid(),
  "paymentId"               UUID NOT NULL,
  "provider"                "PaymentProvider" NOT NULL,
  "amount"                  DECIMAL(12,2) NOT NULL,
  "currency"                VARCHAR(3) NOT NULL,
  "providerRefundReference" TEXT,
  "externalRefundedAt"      TIMESTAMP(3),
  "reason"                  TEXT NOT NULL,
  "idempotencyKey"          TEXT NOT NULL,
  "recordedById"            UUID NOT NULL,
  "reconciliationCaseId"    UUID,
  "createdAt"               TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PaymentRefundRecord_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PaymentReconciliationCase_dedupeKey_key" ON "PaymentReconciliationCase"("dedupeKey");

-- Case list, newest first, optionally by status.
CREATE INDEX "PaymentReconciliationCase_status_createdAt_idx" ON "PaymentReconciliationCase"("status", "createdAt");
CREATE INDEX "PaymentReconciliationCase_reason_status_createdAt_idx" ON "PaymentReconciliationCase"("reason", "status", "createdAt");
CREATE INDEX "PaymentReconciliationCase_provider_createdAt_idx" ON "PaymentReconciliationCase"("provider", "createdAt");

-- Cases of one payment (payment detail page, refund-report indicator).
CREATE INDEX "PaymentReconciliationCase_paymentId_status_idx" ON "PaymentReconciliationCase"("paymentId", "status");

-- Search by the provider's payment identifier.
CREATE INDEX "PaymentReconciliationCase_providerPaymentId_idx" ON "PaymentReconciliationCase"("providerPaymentId");

CREATE UNIQUE INDEX "PaymentRefundRecord_idempotencyKey_key" ON "PaymentRefundRecord"("idempotencyKey");
CREATE UNIQUE INDEX "PaymentRefundRecord_provider_providerRefundReference_key" ON "PaymentRefundRecord"("provider", "providerRefundReference");
CREATE INDEX "PaymentRefundRecord_paymentId_createdAt_idx" ON "PaymentRefundRecord"("paymentId", "createdAt");
CREATE INDEX "PaymentRefundRecord_reconciliationCaseId_idx" ON "PaymentRefundRecord"("reconciliationCaseId");

ALTER TABLE "PaymentReconciliationCase" ADD CONSTRAINT "PaymentReconciliationCase_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PaymentReconciliationCase" ADD CONSTRAINT "PaymentReconciliationCase_linkedById_fkey" FOREIGN KEY ("linkedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PaymentReconciliationCase" ADD CONSTRAINT "PaymentReconciliationCase_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PaymentReconciliationCase" ADD CONSTRAINT "PaymentReconciliationCase_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "PaymentRefundRecord" ADD CONSTRAINT "PaymentRefundRecord_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PaymentRefundRecord" ADD CONSTRAINT "PaymentRefundRecord_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PaymentRefundRecord" ADD CONSTRAINT "PaymentRefundRecord_reconciliationCaseId_fkey" FOREIGN KEY ("reconciliationCaseId") REFERENCES "PaymentReconciliationCase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------------------------------
-- Rules Prisma cannot express (they must survive every later migration; see the note in prisma/schema.prisma).
-- ---------------------------------------------------------------------------------------------------------------------

-- A closed case always says who closed it, when, and why; an open case has not been closed.
ALTER TABLE "PaymentReconciliationCase" ADD CONSTRAINT "PaymentReconciliationCase_resolution_check" CHECK (
  (
    "status" IN ('RESOLVED', 'DISMISSED')
    AND "resolvedAt" IS NOT NULL
    AND "resolvedById" IS NOT NULL
    AND char_length(btrim("resolutionNote")) > 0
  )
  OR (
    "status" IN ('OPEN', 'UNDER_REVIEW')
    AND "resolvedAt" IS NULL
  )
);

-- A case under review records the reviewer.
ALTER TABLE "PaymentReconciliationCase" ADD CONSTRAINT "PaymentReconciliationCase_review_check" CHECK (
  "status" <> 'UNDER_REVIEW' OR ("reviewedAt" IS NOT NULL AND "reviewedById" IS NOT NULL)
);

-- A manual link is only ever made by an administrator, with an explanation, onto a real payment.
ALTER TABLE "PaymentReconciliationCase" ADD CONSTRAINT "PaymentReconciliationCase_manual_link_check" CHECK (
  "linkedManually" = false
  OR (
    "paymentId" IS NOT NULL
    AND "linkedById" IS NOT NULL
    AND "linkedAt" IS NOT NULL
    AND char_length(btrim("linkNote")) > 0
  )
);

-- The signed transaction amount and its currency travel together.
ALTER TABLE "PaymentReconciliationCase" ADD CONSTRAINT "PaymentReconciliationCase_amount_currency_check" CHECK (
  ("signedAmount" IS NULL) = ("currency" IS NULL)
  AND ("signedAmount" IS NULL OR "signedAmount" >= 0)
);

ALTER TABLE "PaymentRefundRecord" ADD CONSTRAINT "PaymentRefundRecord_amount_positive_check" CHECK ("amount" > 0);
ALTER TABLE "PaymentRefundRecord" ADD CONSTRAINT "PaymentRefundRecord_reason_not_blank_check" CHECK (char_length(btrim("reason")) > 0);
ALTER TABLE "PaymentRefundRecord" ADD CONSTRAINT "PaymentRefundRecord_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$');
ALTER TABLE "PaymentRefundRecord" ADD CONSTRAINT "PaymentRefundRecord_reference_not_blank_check" CHECK ("providerRefundReference" IS NULL OR char_length(btrim("providerRefundReference")) > 0);

-- ---------------------------------------------------------------------------------------------------------------------
-- Backlog from Phase 5.1: refund reports that were only ever logged AND stored as a PaymentEvent.
--
-- The Phase 5.1 webhook stored every `refund_reported` callback as a PaymentEvent with providerEventId
-- `transaction:<id>:REFUND_REPORTED` (an authenticated, HMAC-verified fact) and, in the same step, logged it. Those are the
-- only reconciliation facts that exist durably today, so they become OPEN cases and are no longer reachable only by
-- reading history. The other reasons existed only in logs and cannot be reconstructed; nothing is invented for them.
--
-- Idempotent (ON CONFLICT DO NOTHING on the unique dedupe key, same format as lib/payments/reconciliation.ts), reads
-- only PaymentEvent, writes only the new table, and carries no amount (the event row never stored one).
-- ---------------------------------------------------------------------------------------------------------------------
INSERT INTO "PaymentReconciliationCase" (
  "dedupeKey", "provider", "reason", "status", "eventType", "eventStatus", "providerPaymentId", "providerEventId",
  "paymentId", "createdAt", "updatedAt"
)
SELECT
  e."provider"::text || ':refund_reported:' || e."providerEventId",
  e."provider", 'REFUND_REPORTED', 'OPEN', e."eventType", 'REFUND_REPORTED', p."providerPaymentId", e."providerEventId",
  e."paymentId", e."processedAt", CURRENT_TIMESTAMP
FROM "PaymentEvent" e
JOIN "Payment" p ON p."id" = e."paymentId"
WHERE e."providerEventId" LIKE '%:REFUND_REPORTED'
ON CONFLICT ("dedupeKey") DO NOTHING;
