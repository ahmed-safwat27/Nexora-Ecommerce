-- Phase 4D: copy legacy "User"."address" JSON into the "Address" table.
--
-- INSERT-ONLY AND RE-RUNNABLE. It only INSERTs, never touches "User"."address" or any "Order", and
-- skips every user who already has ANY "Address" row. So running it again never creates a duplicate
-- and never overwrites an address the customer edited in the new application.
--
-- WHAT IT DOES NOT DO (Phase 4D.1 finding): it does NOT reconcile. If a customer was already migrated
-- and a Phase 4C (legacy-writing) application instance then saved a NEWER address into "User"."address",
-- re-running this script skips that customer and the new application keeps reading the stale "Address"
-- row. That is deliberate: once an "Address" row exists, nothing in the database tells "stale copy of an
-- older legacy value" apart from "address the customer edited in the new application", so any
-- automatic overwrite could destroy a real edit. The hazard is removed by the rollout ORDER instead:
-- every Phase 4C instance is stopped BEFORE the migration (and therefore before its backfill) runs and
-- stays stopped. Follow docs/address-book.md section 3 ("Safe rollout"), and verify with
-- scripts/address-rollout-check.sql before the new application receives traffic.
--
-- Safe to run at any time. What it is good for: a customer with a valid legacy address and NO "Address"
-- row at all (reported as NOT_MIGRATED by scripts/address-rollout-check.sql).
--
-- What is copied: exactly the fields the old shippingAddressSchema required, trimmed, and only when
-- they satisfy the same length rules (fullName 2-100, address 5-200, city 2-100, postalCode 2-20,
-- country 2-100). Nothing is invented: no label, no default text, no guessed coordinates.
--   * A legacy value that is not a JSON object, or is missing/not a string for any required field,
--     or breaks a length rule, is NOT migrated. It stays in "User"."address" untouched.
--   * An otherwise valid address whose OPTIONAL parts are unusable is migrated without those parts:
--       - phone: kept only if 8-20 characters matching ^\+?[0-9 ()-]+$ (the old rule)
--       - latitude/longitude: kept only as a PAIR of JSON numbers inside the Egypt delivery box
--         (lat 21.5..32, lng 24.5..37, = lib/egypt-bounds.ts when this migration was written);
--         otherwise both are dropped
--       - formattedAddress / placeId: kept only together with a kept pin, non-blank, max 300
--     The original JSON is still in "User"."address", so nothing is lost.
--   * Each migrated address becomes that user's DEFAULT (a user had at most one legacy address).
INSERT INTO "Address" (
  "userId", "fullName", "address", "city", "postalCode", "country", "phone",
  "latitude", "longitude", "formattedAddress", "placeId", "isDefault", "createdAt", "updatedAt"
)
SELECT
  c."userId", c."fullName", c."street", c."city", c."postalCode", c."country",
  CASE WHEN c."phoneOk" THEN c."phone" END,
  CASE WHEN c."coordsOk" THEN c."latN"::double precision END,
  CASE WHEN c."coordsOk" THEN c."lngN"::double precision END,
  CASE WHEN c."coordsOk" AND c."formatted" IS NOT NULL AND char_length(c."formatted") BETWEEN 1 AND 300 THEN c."formatted" END,
  CASE WHEN c."coordsOk" AND c."placeIdText" IS NOT NULL AND char_length(c."placeIdText") BETWEEN 1 AND 300 THEN c."placeIdText" END,
  true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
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
      AND NOT EXISTS (SELECT 1 FROM "Address" existing WHERE existing."userId" = u."id")
  ) f
) c
WHERE char_length(c."fullName")   BETWEEN 2 AND 100
  AND char_length(c."street")     BETWEEN 5 AND 200
  AND char_length(c."city")       BETWEEN 2 AND 100
  AND char_length(c."postalCode") BETWEEN 2 AND 20
  AND char_length(c."country")    BETWEEN 2 AND 100;
