-- Phase 4D: customer address book (dedicated "Address" table) + additive backfill.
--
-- WHAT THIS DOES
--   1. Creates "Address": one row per saved address, owned by exactly one "User" (ON DELETE CASCADE).
--   2. Adds database-level integrity that Prisma cannot express (listed below). Prisma never sees
--      these objects; every future migration must keep them (see prisma/schema.prisma and
--      docs/address-book.md).
--   3. Copies each valid legacy "User"."address" JSON into "Address" as that user's default.
--
-- WHAT THIS DELIBERATELY DOES NOT DO
--   * It does not modify or drop "User"."address" (kept as a read-only fallback in this phase).
--   * It does not touch "Order" or "Order"."shippingAddress". There is NO foreign key from "Order"
--     (or any other table) to "Address": order addresses stay immutable JSON snapshots.
--   * It does not invent data: no label, no default text, no guessed coordinates.
--
-- ROLLBACK (forward-only policy; this migration is purely additive)
--   "Address" is a new table and nothing else was changed, so the schema rollback is
--   `DROP TABLE "Address";` after deploying the previous application version. Addresses created or
--   edited AFTER this migration exist only in "Address"; docs/address-book.md contains the SQL to
--   copy each default address back into "User"."address" first if that matters.

-- CreateTable
CREATE TABLE "Address" (
  "id"               UUID NOT NULL DEFAULT gen_random_uuid(),
  "userId"           UUID NOT NULL,
  "label"            VARCHAR(40),
  "fullName"         VARCHAR(100) NOT NULL,
  "address"          VARCHAR(200) NOT NULL,
  "city"             VARCHAR(100) NOT NULL,
  "postalCode"       VARCHAR(20) NOT NULL,
  "country"          VARCHAR(100) NOT NULL,
  "phone"            VARCHAR(20),
  "latitude"         DOUBLE PRECISION,
  "longitude"        DOUBLE PRECISION,
  "formattedAddress" VARCHAR(300),
  "placeId"          VARCHAR(300),
  "isDefault"        BOOLEAN NOT NULL DEFAULT false,
  "createdAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"        TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Address_pkey" PRIMARY KEY ("id")
);

-- Address list per user, most recently updated first (its leading column also serves the foreign key).
CREATE INDEX "Address_userId_updatedAt_idx" ON "Address"("userId", "updatedAt" DESC);

-- AddForeignKey
ALTER TABLE "Address" ADD CONSTRAINT "Address_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- At most ONE default address per user, enforced by the database for concurrent transactions too.
-- This is a PARTIAL unique index on "userId" alone. A compound unique on ("userId", "isDefault")
-- would be wrong: it would also allow only one NON-default address per user.
CREATE UNIQUE INDEX "Address_one_default_per_user" ON "Address"("userId") WHERE "isDefault" = true;

-- Latitude and longitude are stored together or not at all.
ALTER TABLE "Address" ADD CONSTRAINT "Address_coordinates_pair_check"
  CHECK (("latitude" IS NULL) = ("longitude" IS NULL));
-- Valid ranges. NaN and +/-Infinity fail BETWEEN, so they are rejected too. (The narrower Egypt
-- delivery box stays an application rule in lib/egypt-bounds.ts so it can change without a migration.)
ALTER TABLE "Address" ADD CONSTRAINT "Address_latitude_range_check"
  CHECK ("latitude" IS NULL OR "latitude" BETWEEN -90 AND 90);
ALTER TABLE "Address" ADD CONSTRAINT "Address_longitude_range_check"
  CHECK ("longitude" IS NULL OR "longitude" BETWEEN -180 AND 180);
-- Map metadata describes a pin, so it cannot exist without one.
ALTER TABLE "Address" ADD CONSTRAINT "Address_map_metadata_requires_pin_check"
  CHECK ("latitude" IS NOT NULL OR ("formattedAddress" IS NULL AND "placeId" IS NULL));
-- Required text is never blank, and a label is either absent or non-blank.
ALTER TABLE "Address" ADD CONSTRAINT "Address_required_text_not_blank_check"
  CHECK (btrim("fullName") <> '' AND btrim("address") <> '' AND btrim("city") <> '' AND btrim("postalCode") <> '' AND btrim("country") <> '');
ALTER TABLE "Address" ADD CONSTRAINT "Address_label_not_blank_check"
  CHECK ("label" IS NULL OR btrim("label") <> '');

-- Backfill (identical to scripts/address-backfill.sql, which is the re-runnable copy; a test keeps
-- the two in sync). Rules and skipped cases are documented at the top of that file.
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

-- Report what happened. Counts only, never customer data. Visible in the `prisma migrate deploy` output.
DO $$
DECLARE
  legacy_total    integer;
  migrated_total  integer;
BEGIN
  SELECT count(*) INTO legacy_total
    FROM "User" WHERE "address" IS NOT NULL AND jsonb_typeof("address"::jsonb) = 'object';
  SELECT count(*) INTO migrated_total FROM "Address";
  RAISE NOTICE 'Phase 4D address backfill: % legacy address object(s) found, % address row(s) now in "Address", % left only in "User"."address" (not migratable, kept untouched).',
    legacy_total, migrated_total, GREATEST(legacy_total - migrated_total, 0);
END $$;
