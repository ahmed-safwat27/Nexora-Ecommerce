-- Phase 4D.1: READ-ONLY rollout gate for the legacy "User"."address" -> "Address" migration.
--
-- Run it with psql, after `npx prisma migrate deploy` and BEFORE the new application receives any
-- traffic (docs/address-book.md section 3):
--
--     psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/address-rollout-check.sql
--
-- It changes no application data: it never writes "User", "Address" or "Order". Its only side effect is
-- a session-local TEMP table, address_rollout_findings, which vanishes when the psql session ends.
-- The output is counts only (no customer data). Expected result of a correct rollout: both counts 0.
--
--   not_migrated_valid_legacy  a user with a valid, migratable legacy address and NO "Address" row.
--                              Harmless and fixed by scripts/address-backfill.sql (insert-only).
--   stale_default_address      a user whose default "Address" row differs from what the backfill would
--                              produce from the CURRENT legacy value. BEFORE the new application has
--                              served any traffic this means a Phase 4C instance wrote "User"."address"
--                              after the migration ran: the drain was incomplete. DO NOT start the new
--                              application; follow section 3 "If the gate reports stale addresses".
--
-- ONLY MEANINGFUL BEFORE THE NEW APPLICATION HAS RUN. Afterwards the "Address" row is the source of
-- truth, the legacy column is legitimately older, and a difference proves nothing. Never act on this
-- report once customers have used the new address book.
--
-- Stale detection compares the ten columns the backfill writes (fullName, address, city, postalCode,
-- country, phone, latitude, longitude, formattedAddress, placeId) with the user's default row, using the
-- SAME derivation as scripts/address-backfill.sql (a test keeps the two derivations identical).

-- (A 'schema "pg_temp" does not exist, skipping' NOTICE on the first run in a session is expected and harmless.)
DROP TABLE IF EXISTS pg_temp.address_rollout_findings;

CREATE TEMP TABLE address_rollout_findings AS
SELECT
  c."userId",
  CASE WHEN NOT EXISTS (SELECT 1 FROM "Address" anyrow WHERE anyrow."userId" = c."userId")
       THEN 'NOT_MIGRATED' ELSE 'STALE_DEFAULT_ADDRESS' END AS "finding"
FROM (
  SELECT
    f.*,
    (f."phone" IS NOT NULL
      AND char_length(f."phone") BETWEEN 8 AND 20
      AND f."phone" ~ '^\+?[0-9 ()-]+$') AS "phoneOk",
    (f."latN" IS NOT NULL AND f."lngN" IS NOT NULL
      AND f."latN" BETWEEN 21.5 AND 32
      AND f."lngN" BETWEEN 24.5 AND 37) AS "coordsOk"
  FROM (
    SELECT
      u."id" AS "userId",
      CASE WHEN jsonb_typeof(u."address"::jsonb -> 'fullName')   = 'string' THEN btrim(u."address"::jsonb ->> 'fullName',   E' \t\r\n') END AS "fullName",
      CASE WHEN jsonb_typeof(u."address"::jsonb -> 'address')    = 'string' THEN btrim(u."address"::jsonb ->> 'address',    E' \t\r\n') END AS "street",
      CASE WHEN jsonb_typeof(u."address"::jsonb -> 'city')       = 'string' THEN btrim(u."address"::jsonb ->> 'city',       E' \t\r\n') END AS "city",
      CASE WHEN jsonb_typeof(u."address"::jsonb -> 'postalCode') = 'string' THEN btrim(u."address"::jsonb ->> 'postalCode', E' \t\r\n') END AS "postalCode",
      CASE WHEN jsonb_typeof(u."address"::jsonb -> 'country')    = 'string' THEN btrim(u."address"::jsonb ->> 'country',    E' \t\r\n') END AS "country",
      CASE WHEN jsonb_typeof(u."address"::jsonb -> 'phone')      = 'string' THEN btrim(u."address"::jsonb ->> 'phone',      E' \t\r\n') END AS "phone",
      CASE WHEN jsonb_typeof(u."address"::jsonb -> 'latitude')   = 'number' THEN (u."address"::jsonb ->> 'latitude')::numeric  END AS "latN",
      CASE WHEN jsonb_typeof(u."address"::jsonb -> 'longitude')  = 'number' THEN (u."address"::jsonb ->> 'longitude')::numeric END AS "lngN",
      CASE WHEN jsonb_typeof(u."address"::jsonb -> 'formattedAddress') = 'string' THEN btrim(u."address"::jsonb ->> 'formattedAddress', E' \t\r\n') END AS "formatted",
      CASE WHEN jsonb_typeof(u."address"::jsonb -> 'placeId')    = 'string' THEN btrim(u."address"::jsonb ->> 'placeId',    E' \t\r\n') END AS "placeIdText"
    FROM "User" u
    WHERE u."address" IS NOT NULL
      AND jsonb_typeof(u."address"::jsonb) = 'object'
  ) f
) c
LEFT JOIN "Address" d ON d."userId" = c."userId" AND d."isDefault"
WHERE char_length(c."fullName")   BETWEEN 2 AND 100
  AND char_length(c."street")     BETWEEN 5 AND 200
  AND char_length(c."city")       BETWEEN 2 AND 100
  AND char_length(c."postalCode") BETWEEN 2 AND 20
  AND char_length(c."country")    BETWEEN 2 AND 100
  AND (
    NOT EXISTS (SELECT 1 FROM "Address" anyrow2 WHERE anyrow2."userId" = c."userId")
    OR (
      d."id" IS NOT NULL
      AND (
        d."fullName"   IS DISTINCT FROM c."fullName"
        OR d."address"    IS DISTINCT FROM c."street"
        OR d."city"       IS DISTINCT FROM c."city"
        OR d."postalCode" IS DISTINCT FROM c."postalCode"
        OR d."country"    IS DISTINCT FROM c."country"
        OR d."phone"      IS DISTINCT FROM (CASE WHEN c."phoneOk" THEN c."phone" END)
        OR d."latitude"   IS DISTINCT FROM (CASE WHEN c."coordsOk" THEN c."latN"::double precision END)
        OR d."longitude"  IS DISTINCT FROM (CASE WHEN c."coordsOk" THEN c."lngN"::double precision END)
        OR d."formattedAddress" IS DISTINCT FROM (CASE WHEN c."coordsOk" AND c."formatted" IS NOT NULL AND char_length(c."formatted") BETWEEN 1 AND 300 THEN c."formatted" END)
        OR d."placeId"    IS DISTINCT FROM (CASE WHEN c."coordsOk" AND c."placeIdText" IS NOT NULL AND char_length(c."placeIdText") BETWEEN 1 AND 300 THEN c."placeIdText" END)
      )
    )
  );

SELECT
  count(*) FILTER (WHERE "finding" = 'NOT_MIGRATED')          AS "not_migrated_valid_legacy",
  count(*) FILTER (WHERE "finding" = 'STALE_DEFAULT_ADDRESS') AS "stale_default_address"
FROM address_rollout_findings;
