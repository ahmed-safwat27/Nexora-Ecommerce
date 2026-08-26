-- Product.price is the denormalized storefront sort key. Keep it aligned with
-- the lowest active variant price; historical OrderItem snapshots are untouched.
UPDATE "Product" AS product
SET "price" = prices."price",
    "updatedAt" = CURRENT_TIMESTAMP
FROM (
  SELECT "productId", MIN("price") AS "price"
  FROM "ProductVariant"
  WHERE "status" = 'ACTIVE'
  GROUP BY "productId"
) AS prices
WHERE product."id" = prices."productId"
  AND product."price" <> prices."price";

-- Public catalog queries require these relations at runtime. These indexes
-- already cover the relation joins and active-state predicates; no additional
-- duplicate index is needed.
