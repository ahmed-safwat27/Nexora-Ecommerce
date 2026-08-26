-- These enums are owned by this migration (commerce engine). They must not
-- be duplicated in `20260815153000_catalog_variants_inventory`, which owns
-- catalog/variant/inventory objects only.
CREATE TYPE "OrderStatus" AS ENUM (
  'PENDING',
  'CONFIRMED',
  'PROCESSING',
  'SHIPPED',
  'DELIVERED',
  'CANCELLED'
);

CREATE TYPE "PaymentStatus" AS ENUM (
  'PENDING',
  'AUTHORIZED',
  'PAID',
  'FAILED',
  'CANCELLED',
  'REFUNDED',
  'PARTIALLY_REFUNDED'
);

CREATE TYPE "PaymentMethod" AS ENUM ('COD', 'ONLINE');

CREATE TYPE "PaymentProvider" AS ENUM ('COD', 'STRIPE', 'PAYMOB');

CREATE TYPE "ShippingMethod" AS ENUM ('STANDARD');

CREATE TYPE "DiscountType" AS ENUM ('PERCENTAGE', 'FIXED');

ALTER TABLE "Cart"
  ADD COLUMN "discountPrice" DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  ADD COLUMN "currency" VARCHAR(3) NOT NULL DEFAULT 'USD',
  ADD COLUMN "couponCode" TEXT;

ALTER TABLE "Order"
  ADD COLUMN "orderNumber" TEXT,
  ADD COLUMN "checkoutKey" TEXT,
  ADD COLUMN "currency" VARCHAR(3) NOT NULL DEFAULT 'USD',
  ADD COLUMN "discountPrice" DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  ADD COLUMN "couponCode" TEXT,
  ADD COLUMN "shippingMethod" "ShippingMethod" NOT NULL DEFAULT 'STANDARD',
  ADD COLUMN "cancelledAt" TIMESTAMP(3);

UPDATE "Order"
SET "orderNumber" = 'NX-' || upper(substr(replace("id"::text, '-', ''), 1, 12)),
    "checkoutKey" = 'legacy-' || "id"::text,
    "paymentMethod" = 'COD';

ALTER TABLE "Order" RENAME COLUMN "itemsPrice" TO "subtotal";
ALTER TABLE "Order" ALTER COLUMN "orderNumber" SET NOT NULL;
ALTER TABLE "Order" ALTER COLUMN "checkoutKey" SET NOT NULL;
-- The old TEXT default must be dropped before the column type can change;
-- PostgreSQL cannot automatically cast a column default across a type
-- change (this was FAILURE 2 in the migration audit).
ALTER TABLE "Order" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "Order" ALTER COLUMN "status" TYPE "OrderStatus" USING "status"::"OrderStatus";
ALTER TABLE "Order" ALTER COLUMN "status" SET DEFAULT 'PENDING';
ALTER TABLE "Order" ALTER COLUMN "paymentMethod" DROP DEFAULT;
ALTER TABLE "Order" ALTER COLUMN "paymentMethod" TYPE "PaymentMethod" USING "paymentMethod"::"PaymentMethod";
ALTER TABLE "Order" ALTER COLUMN "paymentMethod" SET DEFAULT 'COD';

CREATE TABLE "OrderItem" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "orderId" UUID NOT NULL,
  "productId" UUID NOT NULL,
  "variantId" UUID NOT NULL,
  "sku" TEXT NOT NULL,
  "productName" TEXT NOT NULL,
  "variantName" TEXT NOT NULL,
  "slug" TEXT NOT NULL,
  "image" TEXT NOT NULL,
  "unitPrice" DECIMAL(12,2) NOT NULL,
  "quantity" INTEGER NOT NULL,
  "lineTotal" DECIMAL(12,2) NOT NULL,
  CONSTRAINT "OrderItem_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OrderItem_quantity_check" CHECK ("quantity" > 0),
  CONSTRAINT "OrderItem_unit_price_check" CHECK ("unitPrice" >= 0),
  CONSTRAINT "OrderItem_line_total_check" CHECK ("lineTotal" >= 0)
);

INSERT INTO "OrderItem" ("orderId", "productId", "variantId", "sku", "productName", "variantName", "slug", "image", "unitPrice", "quantity", "lineTotal")
SELECT orders."id", (item->>'productId')::uuid, (item->>'variantId')::uuid,
       item->>'sku', item->>'name', item->>'variantName', item->>'slug', item->>'image',
       (item->>'price')::decimal(12,2), (item->>'quantity')::integer,
       round((item->>'price')::numeric * (item->>'quantity')::integer, 2)
FROM "Order" orders CROSS JOIN LATERAL unnest(orders."items") AS item;

CREATE TABLE "Payment" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "orderId" UUID NOT NULL,
  "provider" "PaymentProvider" NOT NULL,
  "method" "PaymentMethod" NOT NULL,
  "status" "PaymentStatus" NOT NULL DEFAULT 'PENDING',
  "amount" DECIMAL(12,2) NOT NULL,
  "currency" VARCHAR(3) NOT NULL,
  "providerPaymentId" TEXT,
  "failureReason" TEXT,
  "paidAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Payment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Payment_amount_check" CHECK ("amount" >= 0)
);

INSERT INTO "Payment" ("orderId", "provider", "method", "status", "amount", "currency", "paidAt")
SELECT "id", 'COD', 'COD', CASE WHEN "isPaid" THEN 'PAID'::"PaymentStatus" ELSE 'PENDING'::"PaymentStatus" END,
       "totalPrice", 'USD', "paidAt" FROM "Order";

CREATE TABLE "PaymentEvent" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "paymentId" UUID NOT NULL,
  "provider" "PaymentProvider" NOT NULL,
  "providerEventId" TEXT NOT NULL,
  "eventType" TEXT NOT NULL,
  "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PaymentEvent_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Coupon" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "code" TEXT NOT NULL,
  "type" "DiscountType" NOT NULL,
  "value" DECIMAL(12,2) NOT NULL,
  "minimumSubtotal" DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  "startsAt" TIMESTAMP(3),
  "expiresAt" TIMESTAMP(3),
  "usageLimit" INTEGER,
  "usedCount" INTEGER NOT NULL DEFAULT 0,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Coupon_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Coupon_value_check" CHECK ("value" > 0),
  CONSTRAINT "Coupon_minimum_check" CHECK ("minimumSubtotal" >= 0),
  CONSTRAINT "Coupon_usage_check" CHECK ("usedCount" >= 0 AND ("usageLimit" IS NULL OR "usageLimit" > 0))
);

ALTER TABLE "Order" DROP COLUMN "items";
ALTER TABLE "Order" DROP COLUMN "isPaid";
ALTER TABLE "Order" DROP COLUMN "paidAt";
ALTER TABLE "Order" DROP COLUMN "isDelivered";

CREATE UNIQUE INDEX "Order_orderNumber_key" ON "Order"("orderNumber");
CREATE UNIQUE INDEX "Order_userId_checkoutKey_key" ON "Order"("userId", "checkoutKey");
CREATE INDEX "Order_status_createdAt_idx" ON "Order"("status", "createdAt");
CREATE INDEX "OrderItem_orderId_idx" ON "OrderItem"("orderId");
CREATE INDEX "OrderItem_productId_variantId_idx" ON "OrderItem"("productId", "variantId");
CREATE UNIQUE INDEX "Payment_providerPaymentId_key" ON "Payment"("providerPaymentId");
CREATE UNIQUE INDEX "Payment_orderId_provider_key" ON "Payment"("orderId", "provider");
CREATE INDEX "Payment_status_createdAt_idx" ON "Payment"("status", "createdAt");
CREATE UNIQUE INDEX "PaymentEvent_provider_providerEventId_key" ON "PaymentEvent"("provider", "providerEventId");
CREATE INDEX "PaymentEvent_paymentId_idx" ON "PaymentEvent"("paymentId");
CREATE UNIQUE INDEX "Coupon_code_key" ON "Coupon"("code");
CREATE INDEX "Coupon_isActive_startsAt_expiresAt_idx" ON "Coupon"("isActive", "startsAt", "expiresAt");

ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PaymentEvent" ADD CONSTRAINT "PaymentEvent_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Order" ADD CONSTRAINT "Order_subtotal_check" CHECK ("subtotal" >= 0);
ALTER TABLE "Order" ADD CONSTRAINT "Order_discount_check" CHECK ("discountPrice" >= 0 AND "discountPrice" <= "subtotal");
ALTER TABLE "Order" ADD CONSTRAINT "Order_shipping_check" CHECK ("shippingPrice" >= 0);
ALTER TABLE "Order" ADD CONSTRAINT "Order_tax_check" CHECK ("taxPrice" >= 0);
ALTER TABLE "Order" ADD CONSTRAINT "Order_total_check" CHECK ("totalPrice" >= 0);
