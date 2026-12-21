-- Track B / AI-1.1: atomic daily quota enforcement (reservation ledger).
--
-- WHAT THIS DOES
--   1. Creates ONE new table, "AiQuotaReservation" (one row per provider-call attempt) with two indexes.
--   2. Backfills it from the last 24 hours of "AiUsageRecord" MODEL_CALL rows, so that switching enforcement from the usage
--      log to this ledger does not hand out a fresh daily allowance at deploy time (quotas keep counting what was already
--      used). The backfill only READS "AiUsageRecord" and only INSERTS into the new table.
--
-- WHAT THIS DELIBERATELY DOES NOT DO
--   * It does not alter, drop or rewrite any existing table, column, index, constraint or enum, and no Commerce table is touched.
--   * It adds no foreign key: "userId" is a plain uuid (like "AiUsageRecord"."userId") so account deletion cannot lower the
--     platform-wide count and the table has no cascade interaction with "User".
--   * It does not delete or change any AI conversation, message or usage history.
--
-- ORDERING: depends only on "AiAssistant" (created by 20261205090000_ai_foundation) and on "AiUsageRecord" for the backfill, so it
-- must sort after that migration; it is independent of every Track A migration.
--
-- ROLLBACK (forward-only policy; the migration is purely additive). After deploying the AI-1 application version:
--     DROP TABLE "AiQuotaReservation";
--   Nothing else needs undoing. The AI-1 code counted "AiUsageRecord" rows, which this migration never modified, so AI-1 resumes
--   with its original (race-prone) behavior.
--
-- TIME ZONE NOTE: Prisma stores DateTime as UTC in TIMESTAMP(3) columns; the backfill compares against the current UTC wall clock
-- (timezone('UTC', now())) so the result does not depend on the session time zone.

-- CreateTable
CREATE TABLE "AiQuotaReservation" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "assistant" "AiAssistant" NOT NULL,
    "userId" UUID NOT NULL,
    "reservedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiQuotaReservation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AiQuotaReservation_userId_assistant_reservedAt_idx" ON "AiQuotaReservation"("userId", "assistant", "reservedAt");

-- CreateIndex
CREATE INDEX "AiQuotaReservation_reservedAt_idx" ON "AiQuotaReservation"("reservedAt");

-- Backfill the rolling window from the audit log (one reservation per recorded model call in the last 24 hours).
INSERT INTO "AiQuotaReservation" ("assistant", "userId", "reservedAt")
SELECT "assistant", "userId", "createdAt"
FROM "AiUsageRecord"
WHERE "kind" = 'MODEL_CALL'
  AND "createdAt" >= timezone('UTC', now()) - INTERVAL '24 hours';
