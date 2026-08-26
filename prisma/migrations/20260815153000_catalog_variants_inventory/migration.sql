-- Catalog restructuring: introduce Category and ProductVariant as first-class
-- tables, move images into ProductImage, and evolve Product into a
-- variant-aware catalog entry.
--
-- NOTE: this migration previously contained a duplicate copy of the
-- Order/Payment/Coupon changes that belong to the
-- `20260815183000_commerce_engine` migration (a copy/paste artifact from an
-- earlier revision). That content has been removed from here — this
-- migration now owns catalog/variant/inventory objects only, matching its
-- name, and `commerce_engine` owns the commerce-engine objects. This is a
-- pre-release migration history (no production database has applied it
-- yet), so rewriting it in place is safe; see docs/architecture.md for the
-- migration-history policy.

CREATE TYPE "CatalogStatus" AS ENUM ('ACTIVE', 'ARCHIVED');

CREATE TYPE "ProductStatus" AS ENUM ('DRAFT', 'ACTIVE', 'ARCHIVED');

CREATE TYPE "VariantStatus" AS ENUM ('ACTIVE', 'ARCHIVED');

-- Category ------------------------------------------------------------

CREATE TABLE "Category" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "name" TEXT NOT NULL,
  "slug" TEXT NOT NULL,
  "description" TEXT,
  "status" "CatalogStatus" NOT NULL DEFAULT 'ACTIVE',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Category_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Category_slug_key" ON "Category"("slug");

CREATE INDEX "Category_status_name_idx" ON "Category"("status", "name");

-- Backfill one Category row per distinct legacy Product.category value.
-- Slugs are derived deterministically from the category name; a numeric
-- suffix is appended on collision so the unique index above never fails.
INSERT INTO "Category" ("name", "slug", "status")
SELECT
  base."name",
  CASE
    WHEN base."rn" = 1 THEN base."baseSlug"
    ELSE base."baseSlug" || '-' || base."rn"::text
  END AS "slug",
  'ACTIVE'
FROM (
  SELECT
    "name",
    "baseSlug",
    ROW_NUMBER() OVER (PARTITION BY "baseSlug" ORDER BY "name") AS "rn"
  FROM (
    SELECT DISTINCT
      "category" AS "name",
      NULLIF(
        trim(both '-' from regexp_replace(lower(trim("category")), '[^a-z0-9]+', '-', 'g')),
        ''
      ) AS "baseSlug"
    FROM "Product"
  ) AS distinct_categories
  WHERE "baseSlug" IS NOT NULL
) AS base;

-- Product: add categoryId, backfill from the legacy text column, then
-- enforce NOT NULL now that every row has a match.
ALTER TABLE "Product" ADD COLUMN "categoryId" UUID;

UPDATE "Product" AS product
SET "categoryId" = category."id"
FROM "Category" AS category
WHERE category."name" = product."category";

ALTER TABLE "Product" ALTER COLUMN "categoryId" SET NOT NULL;

-- Product: new catalog fields.
ALTER TABLE "Product"
  ADD COLUMN "shortDescription" TEXT,
  ADD COLUMN "status" "ProductStatus" NOT NULL DEFAULT 'DRAFT',
  ADD COLUMN "compareAtPrice" DECIMAL(10,2),
  ADD COLUMN "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- Preserve existing business meaning: rows that already existed (and were
-- implicitly live on the storefront before `status` existed) stay visible.
-- Only products created after this migration start out as DRAFT.
UPDATE "Product" SET "status" = 'ACTIVE';

-- ProductImage ----------------------------------------------------------

CREATE TABLE "ProductImage" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "productId" UUID NOT NULL,
  "url" TEXT NOT NULL,
  "altText" TEXT,
  "position" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProductImage_pkey" PRIMARY KEY ("id")
);

-- Backfill one ProductImage row per element of the legacy Product.images
-- array, preserving original order via WITH ORDINALITY.
INSERT INTO "ProductImage" ("productId", "url", "altText", "position")
SELECT
  product."id",
  image."url",
  product."name",
  image."ordinality" - 1
FROM "Product" AS product
CROSS JOIN LATERAL unnest(product."images") WITH ORDINALITY AS image("url", "ordinality");

ALTER TABLE "ProductImage"
  ADD CONSTRAINT "ProductImage_productId_fkey"
  FOREIGN KEY ("productId")
  REFERENCES "Product"("id")
  ON DELETE CASCADE
  ON UPDATE CASCADE;

CREATE UNIQUE INDEX "ProductImage_productId_position_key" ON "ProductImage"("productId", "position");

CREATE INDEX "ProductImage_productId_idx" ON "ProductImage"("productId");

-- ProductVariant ----------------------------------------------------------

CREATE TABLE "ProductVariant" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "productId" UUID NOT NULL,
  "sku" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "size" TEXT,
  "color" TEXT,
  "price" DECIMAL(10,2) NOT NULL,
  "compareAtPrice" DECIMAL(10,2),
  "stock" INTEGER NOT NULL DEFAULT 0,
  "status" "VariantStatus" NOT NULL DEFAULT 'ACTIVE',
  "isDefault" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProductVariant_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ProductVariant_price_check" CHECK ("price" >= 0),
  CONSTRAINT "ProductVariant_stock_check" CHECK ("stock" >= 0)
);

-- Backfill exactly one default variant per legacy Product row, carrying
-- over its price and stock. A deterministic SKU is generated from the
-- product id since no SKU existed pre-migration.
INSERT INTO "ProductVariant" ("productId", "sku", "name", "price", "stock", "status", "isDefault")
SELECT
  "id",
  'LEGACY-' || upper(substr(replace("id"::text, '-', ''), 1, 12)),
  'Default',
  "price",
  "stock",
  'ACTIVE',
  true
FROM "Product";

ALTER TABLE "ProductVariant"
  ADD CONSTRAINT "ProductVariant_productId_fkey"
  FOREIGN KEY ("productId")
  REFERENCES "Product"("id")
  ON DELETE CASCADE
  ON UPDATE CASCADE;

CREATE UNIQUE INDEX "ProductVariant_sku_key" ON "ProductVariant"("sku");

CREATE INDEX "ProductVariant_productId_status_idx" ON "ProductVariant"("productId", "status");

CREATE INDEX "ProductVariant_productId_isDefault_idx" ON "ProductVariant"("productId", "isDefault");

-- Drop legacy Product columns now superseded by Category/ProductVariant/ProductImage.
ALTER TABLE "Product" DROP COLUMN "category";

ALTER TABLE "Product" DROP COLUMN "images";

ALTER TABLE "Product" DROP COLUMN "stock";

-- Product: finish wiring categoryId and add the catalog indexes used by
-- storefront browsing/filtering queries.
ALTER TABLE "Product"
  ADD CONSTRAINT "Product_categoryId_fkey"
  FOREIGN KEY ("categoryId")
  REFERENCES "Category"("id")
  ON DELETE RESTRICT
  ON UPDATE CASCADE;

CREATE INDEX "Product_status_createdAt_idx" ON "Product"("status", "createdAt");

CREATE INDEX "Product_categoryId_status_idx" ON "Product"("categoryId", "status");
