// Phase 5B admin/database integration verification.
//
// This is NOT a replacement for the Prisma-based integration tests in
// tests/integration/*.test.ts. It exists because `prisma generate` cannot
// run in this environment (binaries.prisma.sh is blocked), so the
// generated client those tests depend on cannot be produced either.
//
// What this script DOES do: apply the project's own committed SQL
// migrations (prisma/migrations/*/migration.sql) to a real, disposable
// PostgreSQL database, then run the exact SQL patterns used by
// lib/actions/admin.actions.ts and lib/actions/admin-operations.actions.ts
// directly against it. It verifies database-level guarantees (unique
// constraints, check constraints, the compare-and-swap order-status
// pattern, audit-trail writes) that the application relies on. It does
// NOT execute the Next.js/Server Action layer itself (role check via
// auth(), Zod validation, revalidation) — that remains CODE-VERIFIED only,
// since no generated Prisma client means no Next.js server can run here.
import pg from "pg";

const connectionString = process.env.TEST_DATABASE_URL ?? "postgresql://nexora:nexora_test_pw@localhost:5432/nexora_test";
const pool = new pg.Pool({ connectionString, max: 10 });

let pass = 0, fail = 0;
function report(name, ok, detail) {
  console.log(`${ok ? "PASS" : "FAIL"} - ${name}${detail ? " :: " + detail : ""}`);
  if (ok) pass++; else fail++;
}

async function q(sql, params) {
  const client = await pool.connect();
  try { return await client.query(sql, params); } finally { client.release(); }
}

async function seedAdminAndCategory(suffix) {
  const { rows: [admin] } = await q(`INSERT INTO "User" (id, email, name, role, "updatedAt") VALUES (gen_random_uuid(), $1, 'Phase5B Admin', 'ADMIN', now()) RETURNING id`, [`phase5b-admin-${suffix}@example.com`]);
  const { rows: [customer] } = await q(`INSERT INTO "User" (id, email, name, role, "updatedAt") VALUES (gen_random_uuid(), $1, 'Phase5B Customer', 'USER', now()) RETURNING id`, [`phase5b-customer-${suffix}@example.com`]);
  const { rows: [category] } = await q(`INSERT INTO "Category" (id, name, slug, status, "updatedAt") VALUES (gen_random_uuid(), $1, $2, 'ACTIVE', now()) RETURNING id`, [`Phase5B ${suffix}`, `phase5b-${suffix}`]);
  return { adminId: admin.id, customerId: customer.id, categoryId: category.id };
}

async function cleanupBySuffix(suffix) {
  await q(`DELETE FROM "AdminAuditEvent" WHERE "actorId" IN (SELECT id FROM "User" WHERE email LIKE $1)`, [`phase5b-%-${suffix}%`]);
  await q(`DELETE FROM "Notification" WHERE "orderId" IN (SELECT id FROM "Order" WHERE "orderNumber" LIKE $1)`, [`P5B-${suffix}%`]);
  await q(`DELETE FROM "PaymentEvent" WHERE "paymentId" IN (SELECT id FROM "Payment" WHERE "orderId" IN (SELECT id FROM "Order" WHERE "orderNumber" LIKE $1))`, [`P5B-${suffix}%`]);
  await q(`DELETE FROM "Payment" WHERE "orderId" IN (SELECT id FROM "Order" WHERE "orderNumber" LIKE $1)`, [`P5B-${suffix}%`]);
  await q(`DELETE FROM "OrderItem" WHERE "orderId" IN (SELECT id FROM "Order" WHERE "orderNumber" LIKE $1)`, [`P5B-${suffix}%`]);
  await q(`DELETE FROM "Order" WHERE "orderNumber" LIKE $1`, [`P5B-${suffix}%`]);
  await q(`DELETE FROM "InventoryTransaction" WHERE "variantId" IN (SELECT id FROM "ProductVariant" WHERE sku LIKE $1)`, [`P5B-SKU-${suffix}%`]);
  await q(`DELETE FROM "ProductVariant" WHERE sku LIKE $1`, [`P5B-SKU-${suffix}%`]);
  await q(`DELETE FROM "Product" WHERE slug LIKE $1`, [`phase5b-product-${suffix}%`]);
  await q(`DELETE FROM "Category" WHERE slug LIKE $1`, [`phase5b-${suffix}%`]);
  await q(`DELETE FROM "User" WHERE email LIKE $1`, [`phase5b-%-${suffix}%`]);
}

// --- 1. Product SKU uniqueness (mirrors createProductAction / updateProductAction P2002 handling) ---
async function checkSkuUniqueness() {
  const suffix = "sku" + Date.now();
  const { categoryId } = await seedAdminAndCategory(suffix);
  const { rows: [product] } = await q(`INSERT INTO "Product" (id, name, slug, "shortDescription", status, "categoryId", brand, description, price, "updatedAt") VALUES (gen_random_uuid(), $1, $2, 'test', 'ACTIVE', $3, 'Nexora', 'Integration test product', 100.00, now()) RETURNING id`, [`Product ${suffix}`, `phase5b-product-${suffix}`, categoryId]);
  await q(`INSERT INTO "ProductVariant" (id, "productId", sku, name, price, stock, status, "isDefault", "updatedAt") VALUES (gen_random_uuid(), $1, $2, 'Default', 100.00, 10, 'ACTIVE', true, now())`, [product.id, `P5B-SKU-${suffix}`]);
  try {
    await q(`INSERT INTO "ProductVariant" (id, "productId", sku, name, price, stock, status, "isDefault", "updatedAt") VALUES (gen_random_uuid(), $1, $2, 'Duplicate', 100.00, 5, 'ACTIVE', false, now())`, [product.id, `P5B-SKU-${suffix}`]);
    report("Product.sku unique constraint rejects duplicate SKU", false, "duplicate insert unexpectedly succeeded");
  } catch (error) {
    report("Product.sku unique constraint rejects duplicate SKU", error.code === "23505", error.code);
  }
  await cleanupBySuffix(suffix);
}

// --- 2. Category slug uniqueness (mirrors createCategoryAction P2002 handling) ---
async function checkCategorySlugUniqueness() {
  const suffix = "cat" + Date.now();
  await seedAdminAndCategory(suffix);
  try {
    await q(`INSERT INTO "Category" (id, name, slug, status, "updatedAt") VALUES (gen_random_uuid(), $1, $2, 'ACTIVE', now())`, [`Duplicate ${suffix}`, `phase5b-${suffix}`]);
    report("Category.slug unique constraint rejects duplicate slug", false, "duplicate insert unexpectedly succeeded");
  } catch (error) {
    report("Category.slug unique constraint rejects duplicate slug", error.code === "23505", error.code);
  }
  await cleanupBySuffix(suffix);
}

// --- 3. Inventory transaction consistency check (mirrors updateProductAction's stock-delta write) ---
async function checkInventoryTransactionConsistency() {
  const suffix = "inv" + Date.now();
  const { adminId, categoryId } = await seedAdminAndCategory(suffix);
  const { rows: [product] } = await q(`INSERT INTO "Product" (id, name, slug, "shortDescription", status, "categoryId", brand, description, price, "updatedAt") VALUES (gen_random_uuid(), $1, $2, 'test', 'ACTIVE', $3, 'Nexora', 'Integration test product', 100.00, now()) RETURNING id`, [`Product ${suffix}`, `phase5b-product-${suffix}`, categoryId]);
  const { rows: [variant] } = await q(`INSERT INTO "ProductVariant" (id, "productId", sku, name, price, stock, status, "isDefault", "updatedAt") VALUES (gen_random_uuid(), $1, $2, 'Default', 100.00, 10, 'ACTIVE', true, now()) RETURNING id`, [product.id, `P5B-SKU-${suffix}`]);

  // Correct delta: matches app's `stockAfter = stockBefore + adjustment` invariant.
  try {
    await q(`INSERT INTO "InventoryTransaction" (id, "variantId", "actorId", adjustment, "stockBefore", "stockAfter", reason, note, "createdAt") VALUES (gen_random_uuid(), $1, $2, 5, 10, 15, 'CORRECTION', 'Adjusted from product editor', now())`, [variant.id, adminId]);
    report("InventoryTransaction accepts a consistent stock delta", true);
  } catch (error) {
    report("InventoryTransaction accepts a consistent stock delta", false, error.message);
  }

  // Inconsistent delta: stockAfter != stockBefore + adjustment must be rejected by the DB check constraint.
  try {
    await q(`INSERT INTO "InventoryTransaction" (id, "variantId", "actorId", adjustment, "stockBefore", "stockAfter", reason, note, "createdAt") VALUES (gen_random_uuid(), $1, $2, 5, 15, 999, 'CORRECTION', 'Bad delta', now())`, [variant.id, adminId]);
    report("InventoryTransaction rejects an inconsistent stock delta", false, "inconsistent insert unexpectedly succeeded");
  } catch (error) {
    report("InventoryTransaction rejects an inconsistent stock delta", error.code === "23514", error.code);
  }
  await cleanupBySuffix(suffix);
}

// --- 4. Order status compare-and-swap (mirrors updateOrderStatusAction's claimed = updateMany({ where: { id, status: currentStatus } })) ---
async function checkOrderStatusCompareAndSwap() {
  const suffix = "ord" + Date.now();
  const { customerId } = await seedAdminAndCategory(suffix);
  const { rows: [order] } = await q(
    `INSERT INTO "Order" (id, "orderNumber", "userId", "checkoutKey", status, subtotal, "discountPrice", "shippingPrice", "taxPrice", "totalPrice", currency, "shippingAddress", "createdAt", "updatedAt")
     VALUES (gen_random_uuid(), $1, $2, $3, 'CONFIRMED', 100.00, 0, 75.00, 0, 175.00, 'EGP', '{}', now(), now()) RETURNING id, status`,
    [`P5B-${suffix}`, customerId, `checkout-${suffix}-a`],
  );

  // Simulate two concurrent admins both reading status = 'CONFIRMED' and racing to claim the transition.
  const claim1 = await q(`UPDATE "Order" SET status = 'PROCESSING' WHERE id = $1 AND status = $2`, [order.id, order.status]);
  const claim2 = await q(`UPDATE "Order" SET status = 'PROCESSING' WHERE id = $1 AND status = $2`, [order.id, order.status]);
  report(
    "Order status compare-and-swap: exactly one of two concurrent claims succeeds",
    claim1.rowCount + claim2.rowCount === 1,
    `claim1=${claim1.rowCount} claim2=${claim2.rowCount}`,
  );
  await cleanupBySuffix(suffix);
}

// --- 5. Notification (userId, orderId, type) idempotency guard (mirrors Phase 7's createMany skipDuplicates pattern) ---
async function checkNotificationIdempotency() {
  const suffix = "notif" + Date.now();
  const { adminId, customerId } = await seedAdminAndCategory(suffix);
  const { rows: [order] } = await q(
    `INSERT INTO "Order" (id, "orderNumber", "userId", "checkoutKey", status, subtotal, "discountPrice", "shippingPrice", "taxPrice", "totalPrice", currency, "shippingAddress", "createdAt", "updatedAt")
     VALUES (gen_random_uuid(), $1, $2, $3, 'CONFIRMED', 100.00, 0, 75.00, 0, 175.00, 'EGP', '{}', now(), now()) RETURNING id`,
    [`P5B-${suffix}`, customerId, `checkout-${suffix}-b`],
  );
  await q(`INSERT INTO "Notification" (id, "userId", "orderId", type, title, message, "isRead", "createdAt") VALUES (gen_random_uuid(), $1, $2, 'NEW_ORDER', 'New order received', 'Order total', false, now())`, [adminId, order.id]);
  // ON CONFLICT DO NOTHING mirrors Prisma's createMany({ skipDuplicates: true }).
  const dup = await q(`INSERT INTO "Notification" (id, "userId", "orderId", type, title, message, "isRead", "createdAt") VALUES (gen_random_uuid(), $1, $2, 'NEW_ORDER', 'New order received', 'Order total', false, now()) ON CONFLICT DO NOTHING`, [adminId, order.id]);
  const { rows: countRows } = await q(`SELECT count(*)::int AS n FROM "Notification" WHERE "userId" = $1 AND "orderId" = $2`, [adminId, order.id]);
  report(
    "Notification (userId, orderId, type) unique guard prevents duplicate rows",
    dup.rowCount === 0 && countRows[0].n === 1,
    `insertedOnRetry=${dup.rowCount} totalRows=${countRows[0].n}`,
  );
  await cleanupBySuffix(suffix);
}

// --- 6. Payment single-collection guard (partial unique index on (orderId) WHERE status = 'PAID') ---
async function checkPaymentSingleCollectionGuard() {
  const suffix = "pay" + Date.now();
  const { customerId } = await seedAdminAndCategory(suffix);
  const { rows: [order] } = await q(
    `INSERT INTO "Order" (id, "orderNumber", "userId", "checkoutKey", status, subtotal, "discountPrice", "shippingPrice", "taxPrice", "totalPrice", currency, "shippingAddress", "createdAt", "updatedAt")
     VALUES (gen_random_uuid(), $1, $2, $3, 'PENDING', 100.00, 0, 75.00, 0, 175.00, 'EGP', '{}', now(), now()) RETURNING id`,
    [`P5B-${suffix}`, customerId, `checkout-${suffix}-c`],
  );
  await q(`INSERT INTO "Payment" (id, "orderId", provider, method, status, amount, currency, "idempotencyKey", "createdAt", "updatedAt") VALUES (gen_random_uuid(), $1, 'PAYMOB', 'ONLINE', 'PAID', 175.00, 'EGP', $2, now(), now())`, [order.id, `key-a-${suffix}`]);
  try {
    await q(`INSERT INTO "Payment" (id, "orderId", provider, method, status, amount, currency, "idempotencyKey", "createdAt", "updatedAt") VALUES (gen_random_uuid(), $1, 'PAYMOB', 'ONLINE', 'PAID', 175.00, 'EGP', $2, now(), now())`, [order.id, `key-b-${suffix}`]);
    report("Payment single-collection guard rejects a second PAID row for one order", false, "second PAID payment unexpectedly succeeded");
  } catch (error) {
    report("Payment single-collection guard rejects a second PAID row for one order", error.code === "23505", error.code);
  }
  await cleanupBySuffix(suffix);
}

// --- 7. Order financial-consistency check constraint (mirrors checkout's total computation) ---
async function checkOrderTotalConsistency() {
  const suffix = "tot" + Date.now();
  const { customerId } = await seedAdminAndCategory(suffix);
  try {
    await q(
      `INSERT INTO "Order" (id, "orderNumber", "userId", "checkoutKey", status, subtotal, "discountPrice", "shippingPrice", "taxPrice", "totalPrice", currency, "shippingAddress", "createdAt", "updatedAt")
       VALUES (gen_random_uuid(), $1, $2, $3, 'PENDING', 100.00, 0, 75.00, 0, 999.00, 'EGP', '{}', now(), now())`,
      [`P5B-${suffix}`, customerId, `checkout-${suffix}-d`],
    );
    report("Order_total_consistency_check rejects a mismatched total", false, "inconsistent total unexpectedly succeeded");
  } catch (error) {
    report("Order_total_consistency_check rejects a mismatched total", error.code === "23514", error.code);
  }
  await cleanupBySuffix(suffix);
}

async function main() {
  await checkSkuUniqueness();
  await checkCategorySlugUniqueness();
  await checkInventoryTransactionConsistency();
  await checkOrderStatusCompareAndSwap();
  await checkNotificationIdempotency();
  await checkPaymentSingleCollectionGuard();
  await checkOrderTotalConsistency();
  console.log(`\n${pass} passed, ${fail} failed`);
  await pool.end();
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((error) => { console.error(error); process.exit(1); });
