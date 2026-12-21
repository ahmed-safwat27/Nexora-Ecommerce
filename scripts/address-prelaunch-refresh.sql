-- Phase 4D.1: PRE-LAUNCH refresh of stale migrated addresses. EMERGENCY USE ONLY.
--
-- Use it ONLY when scripts/address-rollout-check.sql reported stale_default_address > 0 AND the new
-- application has NEVER been started against this database (it has served no traffic and written no
-- address). In that state every "Address" row is output of the migration, so a stale one can safely be
-- rebuilt from the current legacy value. It is NOT part of a normal rollout, and NEVER a tool to run on a
-- live address book: once customers have used the new application it can lose a real edit.
--
-- It must run in the SAME psql session as the check script (it reads that session's TEMP table
-- address_rollout_findings and fails closed if the table is absent), inside one transaction together
-- with the insert-only backfill, so a failure leaves nothing half done:
--
--     psql "$DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
--     \i scripts/address-rollout-check.sql
--     BEGIN;
--     \i scripts/address-prelaunch-refresh.sql
--     \i scripts/address-backfill.sql
--     COMMIT;
--     \i scripts/address-rollout-check.sql
--     SQL
--
-- Guards (belt and braces, in SQL, on top of the "new application never ran" precondition). A row is
-- deleted only if ALL of these hold:
--   * the check script flagged its user as STALE_DEFAULT_ADDRESS;
--   * it is the user's ONLY address row and it is the default (a pristine migrated user has exactly one;
--     a second address means somebody used the new address book, so the user is left alone);
--   * "updatedAt" = "createdAt" (the migration writes both from one CURRENT_TIMESTAMP; any later edit,
--     including a profile save in the new application, moves "updatedAt", so an edited row is never deleted).
-- A flagged row that fails a guard is simply left in place; the final check run still lists it and it needs
-- a human decision. The insert-only backfill then recreates the deleted users' rows from the current
-- legacy value. Orders are never touched (no foreign key to "Address").
DELETE FROM "Address" a
USING address_rollout_findings s
WHERE s."finding" = 'STALE_DEFAULT_ADDRESS'
  AND a."userId" = s."userId"
  AND a."isDefault"
  AND a."updatedAt" = a."createdAt"
  AND (SELECT count(*) FROM "Address" x WHERE x."userId" = a."userId") = 1;
