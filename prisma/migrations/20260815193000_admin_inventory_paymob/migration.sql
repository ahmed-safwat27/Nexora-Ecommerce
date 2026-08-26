CREATE TYPE "InventoryReason" AS ENUM ('RESTOCK', 'DAMAGE', 'CORRECTION', 'RETURN', 'MANUAL_ADJUSTMENT');

ALTER TABLE "Cart" ALTER COLUMN "currency" SET DEFAULT 'EGP';
ALTER TABLE "Order" ALTER COLUMN "currency" SET DEFAULT 'EGP';
UPDATE "Cart" SET "currency" = 'EGP' WHERE "currency" = 'USD';
UPDATE "Order" SET "currency" = 'EGP' WHERE "currency" = 'USD';
UPDATE "Payment" SET "currency" = 'EGP' WHERE "currency" = 'USD';

ALTER TABLE "OrderItem" ADD COLUMN "categoryId" UUID, ADD COLUMN "categoryName" TEXT;
UPDATE "OrderItem" item SET "categoryId" = product."categoryId", "categoryName" = category."name"
FROM "Product" product JOIN "Category" category ON category."id" = product."categoryId"
WHERE item."productId" = product."id";
ALTER TABLE "OrderItem" ALTER COLUMN "categoryId" SET NOT NULL, ALTER COLUMN "categoryName" SET NOT NULL;
CREATE INDEX "OrderItem_categoryId_idx" ON "OrderItem"("categoryId");

DROP INDEX IF EXISTS "Payment_orderId_provider_key";
ALTER TABLE "Payment" ADD COLUMN "idempotencyKey" TEXT, ADD COLUMN "checkoutUrl" TEXT, ADD COLUMN "initiationStartedAt" TIMESTAMP(3);
UPDATE "Payment" SET "idempotencyKey" = 'legacy-' || "id"::text;
ALTER TABLE "Payment" ALTER COLUMN "idempotencyKey" SET NOT NULL;
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_idempotency_key_check" CHECK (length("idempotencyKey") > 0);
CREATE UNIQUE INDEX "Payment_orderId_idempotencyKey_key" ON "Payment"("orderId", "idempotencyKey");
CREATE INDEX "Payment_orderId_createdAt_idx" ON "Payment"("orderId", "createdAt");
CREATE INDEX "Payment_provider_status_createdAt_idx" ON "Payment"("provider", "status", "createdAt");
CREATE INDEX "Payment_currency_status_createdAt_idx" ON "Payment"("currency", "status", "createdAt");
CREATE INDEX "Order_currency_status_createdAt_idx" ON "Order"("currency", "status", "createdAt");
CREATE INDEX "ProductVariant_status_stock_idx" ON "ProductVariant"("status", "stock");

CREATE TABLE "InventoryTransaction" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "variantId" UUID NOT NULL,
  "actorId" UUID NOT NULL,
  "adjustment" INTEGER NOT NULL,
  "stockBefore" INTEGER NOT NULL,
  "stockAfter" INTEGER NOT NULL,
  "reason" "InventoryReason" NOT NULL,
  "note" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "InventoryTransaction_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "InventoryTransaction_adjustment_check" CHECK ("adjustment" <> 0),
  CONSTRAINT "InventoryTransaction_stock_check" CHECK ("stockBefore" >= 0 AND "stockAfter" >= 0 AND "stockAfter" = "stockBefore" + "adjustment")
);

CREATE TABLE "AdminAuditEvent" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "actorId" UUID NOT NULL,
  "action" TEXT NOT NULL,
  "resourceType" TEXT NOT NULL,
  "resourceId" TEXT NOT NULL,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AdminAuditEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "InventoryTransaction_variantId_createdAt_idx" ON "InventoryTransaction"("variantId", "createdAt");
CREATE INDEX "InventoryTransaction_actorId_createdAt_idx" ON "InventoryTransaction"("actorId", "createdAt");
CREATE INDEX "AdminAuditEvent_resourceType_resourceId_createdAt_idx" ON "AdminAuditEvent"("resourceType", "resourceId", "createdAt");
CREATE INDEX "AdminAuditEvent_actorId_createdAt_idx" ON "AdminAuditEvent"("actorId", "createdAt");
ALTER TABLE "InventoryTransaction" ADD CONSTRAINT "InventoryTransaction_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "InventoryTransaction" ADD CONSTRAINT "InventoryTransaction_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AdminAuditEvent" ADD CONSTRAINT "AdminAuditEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
