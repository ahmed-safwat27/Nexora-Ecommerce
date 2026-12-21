-- Phase 6.1 (finding B): make the note rules real CHECK constraints. ADDITIVE; it only replaces four constraints of the
-- Phase 6 migration (which is NOT edited) with strictly more precise ones.
--
-- Two defects, both found by writing to the database directly instead of through the application:
--
--  1. NULL notes were accepted. The Phase 6 constraints used `char_length(btrim("resolutionNote")) > 0` and
--     `char_length(btrim("linkNote")) > 0` on NULLABLE columns. For a NULL note that expression is NULL, and PostgreSQL
--     accepts a CHECK that evaluates to NULL. Inside `a AND b AND NULL` the whole conjunction is NULL, so a RESOLVED or
--     DISMISSED case without a note, and a manual link without a note, were accepted (Zod was the only guard).
--     Fix: require `IS NOT NULL` explicitly, so every operand is definitely TRUE or FALSE.
--
--  2. "Blank" meant "spaces only". btrim() removes only spaces, so a note made of tabs or line breaks passed. The rule is
--     now "contains at least one non-whitespace character" (`~ '[^[:space:]]'`), which matches what the application's
--     trimmed Zod validation already required. The same gap existed in the refund record's `reason` and optional
--     `providerRefundReference` checks, so those two are tightened the same way.
--
-- The remaining Phase 6 constraints were audited for the NULL problem: review_check and amount_currency_check only test
-- IS [NOT] NULL or non-null operands, the refund amount/currency checks are on NOT NULL columns, so they are unaffected.
--
-- Existing rows: every row the application ever wrote carries a note of at least 10 characters after trimming (Zod), so no
-- valid row violates the new rules. The guard below nevertheless stops the migration with a readable message, before
-- anything is changed, if a row written by hand does.
-- Rollback (manual): drop the four constraints and re-add the Phase 6 definitions from 20261213090000.

DO $$
DECLARE
  bad_closed bigint;
  bad_linked bigint;
  bad_reason bigint;
  bad_reference bigint;
BEGIN
  SELECT count(*) INTO bad_closed FROM "PaymentReconciliationCase"
    WHERE "status" IN ('RESOLVED', 'DISMISSED') AND ("resolutionNote" IS NULL OR "resolutionNote" !~ '[^[:space:]]');
  SELECT count(*) INTO bad_linked FROM "PaymentReconciliationCase"
    WHERE "linkedManually" AND ("linkNote" IS NULL OR "linkNote" !~ '[^[:space:]]');
  SELECT count(*) INTO bad_reason FROM "PaymentRefundRecord" WHERE "reason" !~ '[^[:space:]]';
  SELECT count(*) INTO bad_reference FROM "PaymentRefundRecord" WHERE "providerRefundReference" IS NOT NULL AND "providerRefundReference" !~ '[^[:space:]]';
  IF bad_closed > 0 OR bad_linked > 0 OR bad_reason > 0 OR bad_reference > 0 THEN
    RAISE EXCEPTION 'Phase 6.1: % closed case(s) without a resolution note and % manual link(s) without a link note, % refund record(s) with a blank reason and % with a blank reference must be fixed by hand before this migration can add the constraints', bad_closed, bad_linked, bad_reason, bad_reference;
  END IF;
END $$;

ALTER TABLE "PaymentReconciliationCase" DROP CONSTRAINT "PaymentReconciliationCase_resolution_check";
ALTER TABLE "PaymentReconciliationCase" ADD CONSTRAINT "PaymentReconciliationCase_resolution_check" CHECK (
  (
    "status" IN ('RESOLVED', 'DISMISSED')
    AND "resolvedAt" IS NOT NULL
    AND "resolvedById" IS NOT NULL
    AND "resolutionNote" IS NOT NULL
    AND "resolutionNote" ~ '[^[:space:]]'
  )
  OR (
    "status" IN ('OPEN', 'UNDER_REVIEW')
    AND "resolvedAt" IS NULL
  )
);

ALTER TABLE "PaymentReconciliationCase" DROP CONSTRAINT "PaymentReconciliationCase_manual_link_check";
ALTER TABLE "PaymentReconciliationCase" ADD CONSTRAINT "PaymentReconciliationCase_manual_link_check" CHECK (
  "linkedManually" = false
  OR (
    "paymentId" IS NOT NULL
    AND "linkedById" IS NOT NULL
    AND "linkedAt" IS NOT NULL
    AND "linkNote" IS NOT NULL
    AND "linkNote" ~ '[^[:space:]]'
  )
);

ALTER TABLE "PaymentRefundRecord" DROP CONSTRAINT "PaymentRefundRecord_reason_not_blank_check";
ALTER TABLE "PaymentRefundRecord" ADD CONSTRAINT "PaymentRefundRecord_reason_not_blank_check" CHECK ("reason" ~ '[^[:space:]]');

ALTER TABLE "PaymentRefundRecord" DROP CONSTRAINT "PaymentRefundRecord_reference_not_blank_check";
ALTER TABLE "PaymentRefundRecord" ADD CONSTRAINT "PaymentRefundRecord_reference_not_blank_check" CHECK ("providerRefundReference" IS NULL OR "providerRefundReference" ~ '[^[:space:]]');
