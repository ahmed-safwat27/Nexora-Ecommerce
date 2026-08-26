-- Protect new commerce writes without rewriting historical financial snapshots.
-- NOT VALID keeps this forward migration deployable when legacy rows require a
-- separate, explicitly reviewed reconciliation; PostgreSQL still enforces each
-- constraint for every row inserted or updated after deployment.
ALTER TABLE "Cart" ADD CONSTRAINT "Cart_amounts_nonnegative_check"
  CHECK ("itemsPrice" >= 0 AND "discountPrice" >= 0 AND "shippingPrice" >= 0 AND "taxPrice" >= 0 AND "totalPrice" >= 0) NOT VALID;
ALTER TABLE "Cart" ADD CONSTRAINT "Cart_currency_format_check"
  CHECK ("currency" ~ '^[A-Z]{3}$') NOT VALID;
ALTER TABLE "Order" ADD CONSTRAINT "Order_amounts_nonnegative_check"
  CHECK ("subtotal" >= 0 AND "discountPrice" >= 0 AND "discountPrice" <= "subtotal" AND "shippingPrice" >= 0 AND "taxPrice" >= 0 AND "totalPrice" >= 0) NOT VALID;
ALTER TABLE "Order" ADD CONSTRAINT "Order_total_consistency_check"
  CHECK ("totalPrice" = "subtotal" - "discountPrice" + "shippingPrice" + "taxPrice") NOT VALID;
ALTER TABLE "Order" ADD CONSTRAINT "Order_currency_format_check"
  CHECK ("currency" ~ '^[A-Z]{3}$') NOT VALID;
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_quantity_positive_check"
  CHECK ("quantity" > 0) NOT VALID;
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_amount_consistency_check"
  CHECK ("unitPrice" >= 0 AND "lineTotal" = "unitPrice" * "quantity") NOT VALID;
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_amount_nonnegative_check"
  CHECK ("amount" >= 0) NOT VALID;
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_currency_format_check"
  CHECK ("currency" ~ '^[A-Z]{3}$') NOT VALID;
ALTER TABLE "Coupon" ADD CONSTRAINT "Coupon_values_check"
  CHECK ("value" >= 0 AND "minimumSubtotal" >= 0 AND "usedCount" >= 0 AND ("usageLimit" IS NULL OR "usageLimit" >= "usedCount") AND ("type" <> 'PERCENTAGE' OR "value" <= 100)) NOT VALID;
ALTER TABLE "Coupon" ADD CONSTRAINT "Coupon_window_check"
  CHECK ("startsAt" IS NULL OR "expiresAt" IS NULL OR "expiresAt" > "startsAt") NOT VALID;
ALTER TABLE "InventoryTransaction" ADD CONSTRAINT "InventoryTransaction_consistency_check"
  CHECK ("stockBefore" >= 0 AND "stockAfter" >= 0 AND "adjustment" <> 0 AND "stockAfter" = "stockBefore" + "adjustment") NOT VALID;
