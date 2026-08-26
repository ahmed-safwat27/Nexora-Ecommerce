// Phase 3 concurrency verification.
//
// This is NOT a replacement for the Prisma-based integration tests in
// tests/integration/*.test.ts. It exists because `prisma generate` cannot
// run in this environment (binaries.prisma.sh is blocked — see the Phase 3
// report), so the generated client tests/integration/*.test.ts depend on
// cannot be executed here either.
//
// What this script DOES do: run the exact SQL patterns used by the
// application (lib/actions/order.actions.ts, lib/actions/admin.actions.ts,
// lib/payments/events.ts) directly against a real, migrated PostgreSQL
// database, concurrently, and report what actually happened. It is real
// evidence about the database's behavior under contention, not a
// simulation and not a static analysis.
import pg from "pg";

const connectionString = process.env.TEST_DATABASE_URL ?? "postgresql://postgres:postgres@localhost:5432/nexora_test";
const pool = new pg.Pool({ connectionString, max: 20 });

let pass = 0, fail = 0;
function report(name, ok, detail) {
  console.log(`${ok ? "PASS" : "FAIL"} - ${name}${detail ? " :: " + detail : ""}`);
  if (ok) pass++; else fail++;
}

async function q(sql, params) {
  const client = await pool.connect();
  try { return await client.query(sql, params); } finally { client.release(); }
}

async function seedCatalog(suffix) {
  const { rows: [user] } = await q(`INSERT INTO "User" (id, email, name, role, "updatedAt") VALUES (gen_random_uuid(), $1, 'Phase3 Bot', 'ADMIN', now()) RETURNING id`, [`phase3-${suffix}@example.com`]);
  const { rows: [category] } = await q(`INSERT INTO "Category" (id, name, slug, status, "updatedAt") VALUES (gen_random_uuid(), $1, $2, 'ACTIVE', now()) RETURNING id`, [`Phase3 ${suffix}`, `phase3-${suffix}`]);
  const { rows: [product] } = await q(`INSERT INTO "Product" (id, name, slug, "shortDescription", status, "categoryId", brand, description, price, "updatedAt") VALUES (gen_random_uuid(), $1, $2, 'test', 'ACTIVE', $3, 'Nexora', 'Integration test product', 100.00, now()) RETURNING id`, [`Product ${suffix}`, `product-${suffix}`, category.id]);
  return { userId: user.id, categoryId: category.id, productId: product.id };
}

async function seedVariant(productId, suffix, stock) {
  const { rows: [variant] } = await q(`INSERT INTO "ProductVariant" (id, "productId", sku, name, price, stock, status, "isDefault", "updatedAt") VALUES (gen_random_uuid(), $1, $2, 'Default', 100.00, $3, 'ACTIVE', true, now()) RETURNING id`, [productId, `SKU-${suffix}`, stock]);
  return variant.id;
}

async function cleanupBySuffix(suffix) {
  await q(`DELETE FROM "PaymentEvent" WHERE "paymentId" IN (SELECT id FROM "Payment" WHERE "orderId" IN (SELECT id FROM "Order" WHERE "orderNumber" LIKE $1))`, [`P3-${suffix}%`]);
  await q(`DELETE FROM "Payment" WHERE "orderId" IN (SELECT id FROM "Order" WHERE "orderNumber" LIKE $1)`, [`P3-${suffix}%`]);
  await q(`DELETE FROM "OrderItem" WHERE "orderId" IN (SELECT id FROM "Order" WHERE "orderNumber" LIKE $1)`, [`P3-${suffix}%`]);
  await q(`DELETE FROM "Order" WHERE "orderNumber" LIKE $1`, [`P3-${suffix}%`]);
  await q(`DELETE FROM "InventoryTransaction" WHERE "variantId" IN (SELECT id FROM "ProductVariant" WHERE sku LIKE $1)`, [`SKU-${suffix}%`]);
  await q(`DELETE FROM "ProductVariant" WHERE sku LIKE $1`, [`SKU-${suffix}%`]);
  await q(`DELETE FROM "Product" WHERE slug LIKE $1`, [`product-${suffix}%`]);
  await q(`DELETE FROM "Category" WHERE slug LIKE $1`, [`phase3-${suffix}%`]);
  await q(`DELETE FROM "Coupon" WHERE code LIKE $1`, [`P3-${suffix}%`]);
  await q(`DELETE FROM "User" WHERE email LIKE $1`, [`phase3-${suffix}%`]);
}

// --- Scenario A: last-unit contention (Section 10, Scenario A) -----------
async function scenarioLastUnit() {
  const suffix = "lastunit" + Date.now();
  const { productId } = await seedCatalog(suffix);
  const variantId = await seedVariant(productId, suffix, 1);
  // Mirrors: tx.productVariant.updateMany({ where: { id, productId, status: "ACTIVE", stock: { gte: qty } }, data: { stock: { decrement: qty } } })
  const claim = () => q(`UPDATE "ProductVariant" SET stock = stock - 1 WHERE id = $1 AND status = 'ACTIVE' AND stock >= 1`, [variantId]);
  const [r1, r2] = await Promise.all([claim(), claim()]);
  const counts = [r1.rowCount, r2.rowCount].sort();
  const { rows: [{ stock }] } = await q(`SELECT stock FROM "ProductVariant" WHERE id = $1`, [variantId]);
  report("Inventory: last-unit contention (stock=1, 2 concurrent buyers of qty=1)", JSON.stringify(counts) === "[0,1]" && stock === 0, `updateCounts=${JSON.stringify(counts)} finalStock=${stock}`);
  await cleanupBySuffix(suffix);
}

// --- Scenario B: multi-unit contention (Section 10, Scenario B) ----------
async function scenarioMultiUnit() {
  const suffix = "multiunit" + Date.now();
  const { productId } = await seedCatalog(suffix);
  const variantId = await seedVariant(productId, suffix, 5);
  const claim = () => q(`UPDATE "ProductVariant" SET stock = stock - 1 WHERE id = $1 AND status = 'ACTIVE' AND stock >= 1`, [variantId]);
  const results = await Promise.all(Array.from({ length: 15 }, claim));
  const successes = results.filter((r) => r.rowCount === 1).length;
  const { rows: [{ stock }] } = await q(`SELECT stock FROM "ProductVariant" WHERE id = $1`, [variantId]);
  report("Inventory: multi-unit contention (stock=5, 15 concurrent buyers of qty=1)", successes === 5 && stock === 0, `successes=${successes} finalStock=${stock}`);
  await cleanupBySuffix(suffix);
}

// --- Coupon concurrency (Section 12) --------------------------------------
async function scenarioCoupon() {
  const suffix = "coupon" + Date.now();
  const code = `P3-${suffix}`;
  await q(`INSERT INTO "Coupon" (id, code, type, value, "minimumSubtotal", "usageLimit", "usedCount", "isActive", "updatedAt") VALUES (gen_random_uuid(), $1, 'PERCENTAGE', 10, 0, 1, 0, true, now())`, [code]);
  // Mirrors: tx.coupon.updateMany({ where: { id, usedCount: summary.couponUsedCount, isActive: true, OR: [{ usageLimit: null }, { usageLimit: { gt: summary.couponUsedCount } }] }, data: { usedCount: { increment: 1 } } })
  const claim = () => q(`UPDATE "Coupon" SET "usedCount" = "usedCount" + 1 WHERE code = $1 AND "usedCount" = 0 AND "isActive" = true AND ("usageLimit" IS NULL OR "usageLimit" > 0)`, [code]);
  const [r1, r2] = await Promise.all([claim(), claim()]);
  const counts = [r1.rowCount, r2.rowCount].sort();
  const { rows: [{ usedCount }] } = await q(`SELECT "usedCount" FROM "Coupon" WHERE code = $1`, [code]);
  report("Coupon: usageLimit=1, 2 concurrent redemptions", JSON.stringify(counts) === "[0,1]" && usedCount === 1, `updateCounts=${JSON.stringify(counts)} usedCount=${usedCount}`);
  await cleanupBySuffix(suffix);
}

// --- Duplicate webhook / PaymentEvent uniqueness (Section 16) ------------
async function scenarioDuplicateWebhook() {
  const suffix = "webhook" + Date.now();
  const { userId, productId } = await seedCatalog(suffix);
  const variantId = await seedVariant(productId, suffix, 10);
  const orderNumber = `P3-${suffix}`;
  const { rows: [order] } = await q(`INSERT INTO "Order" (id, "orderNumber", "checkoutKey", "userId", "shippingAddress", "paymentMethod", "shippingMethod", currency, subtotal, "discountPrice", "shippingPrice", "taxPrice", "totalPrice", status, "updatedAt") VALUES (gen_random_uuid(), $1, $2, $3, '{"fullName":"Test","address":"1 Nile St","city":"Cairo","postalCode":"11511","country":"Egypt","phone":"+201000000000"}', 'ONLINE', 'STANDARD', 'EGP', 100, 0, 0, 0, 100, 'PENDING', now()) RETURNING id`, [orderNumber, orderNumber, userId]);
  const { rows: [payment] } = await q(`INSERT INTO "Payment" (id, "orderId", provider, method, status, amount, currency, "providerPaymentId", "idempotencyKey") VALUES (gen_random_uuid(), $1, 'PAYMOB', 'ONLINE', 'PENDING', 100, 'EGP', $2, $3) RETURNING id`, [order.id, `provider-${suffix}`, orderNumber]);
  // Mirrors: tx.paymentEvent.createMany({ data: [...], skipDuplicates: true }) relying on @@unique([provider, providerEventId])
  const deliver = () => q(`INSERT INTO "PaymentEvent" (id, "paymentId", provider, "providerEventId", "eventType") VALUES (gen_random_uuid(), $1, 'PAYMOB', $2, 'TRANSACTION') ON CONFLICT ("provider", "providerEventId") DO NOTHING`, [payment.id, `event-${suffix}`]);
  const [r1, r2, r3] = await Promise.all([deliver(), deliver(), deliver()]);
  const inserted = [r1, r2, r3].filter((r) => r.rowCount === 1).length;
  const { rows: countRows } = await q(`SELECT count(*)::int AS c FROM "PaymentEvent" WHERE "paymentId" = $1`, [payment.id]);
  report("Webhook: same provider event delivered 3x concurrently", inserted === 1 && countRows[0].c === 1, `inserted=${inserted} totalRows=${countRows[0].c}`);
  await cleanupBySuffix(suffix);
  return { variantId };
}

// --- Double payment collection (Section 18) — the fix added this phase --
async function scenarioDoubleCollection() {
  const suffix = "dblcollect" + Date.now();
  const { userId } = await seedCatalog(suffix);
  const orderNumber = `P3-${suffix}`;
  const { rows: [order] } = await q(`INSERT INTO "Order" (id, "orderNumber", "checkoutKey", "userId", "shippingAddress", "paymentMethod", "shippingMethod", currency, subtotal, "discountPrice", "shippingPrice", "taxPrice", "totalPrice", status, "updatedAt") VALUES (gen_random_uuid(), $1, $2, $3, '{"fullName":"Test","address":"1 Nile St","city":"Cairo","postalCode":"11511","country":"Egypt","phone":"+201000000000"}', 'ONLINE', 'STANDARD', 'EGP', 100, 0, 0, 0, 100, 'PENDING', now()) RETURNING id`, [orderNumber, orderNumber, userId]);
  // Two distinct Payment rows on the SAME order (as retryPaymobPaymentAction can create with distinct idempotencyKeys), both PENDING.
  const { rows: [p1] } = await q(`INSERT INTO "Payment" (id, "orderId", provider, method, status, amount, currency, "providerPaymentId", "idempotencyKey") VALUES (gen_random_uuid(), $1, 'PAYMOB', 'ONLINE', 'PENDING', 100, 'EGP', $2, $3) RETURNING id`, [order.id, `provider-${suffix}-a`, `${orderNumber}-a`]);
  const { rows: [p2] } = await q(`INSERT INTO "Payment" (id, "orderId", provider, method, status, amount, currency, "providerPaymentId", "idempotencyKey") VALUES (gen_random_uuid(), $1, 'PAYMOB', 'ONLINE', 'PENDING', 100, 'EGP', $2, $3) RETURNING id`, [order.id, `provider-${suffix}-b`, `${orderNumber}-b`]);
  // Both webhooks race to mark PAID. Mirrors the UPDATE in processVerifiedPaymentEvent,
  // now protected by the Payment_order_single_paid_collection partial unique index.
  const markPaid = async (id) => {
    try { await q(`UPDATE "Payment" SET status = 'PAID', "paidAt" = now() WHERE id = $1`, [id]); return "ok"; }
    catch (e) { return e.code === "23505" ? "blocked" : `error:${e.message}`; }
  };
  const [r1, r2] = await Promise.all([markPaid(p1.id), markPaid(p2.id)]);
  const { rows: paidRows } = await q(`SELECT count(*)::int AS c FROM "Payment" WHERE "orderId" = $1 AND status = 'PAID'`, [order.id]);
  const results = [r1, r2].sort();
  report("Payment: two Payment rows on one order both try to go PAID concurrently", paidRows[0].c === 1 && JSON.stringify(results) === '["blocked","ok"]', `results=${JSON.stringify(results)} paidCount=${paidRows[0].c}`);
  await cleanupBySuffix(suffix);
}

// --- Control: verify the guard didn't exist before this phase's migration
async function scenarioGuardIndexPresent() {
  const { rows } = await q(`SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'Payment' AND indexname = 'Payment_order_single_paid_collection'`);
  report("Migration: Payment_order_single_paid_collection index exists", rows.length === 1, rows[0]?.indexdef ?? "MISSING");
}

async function main() {
  await scenarioGuardIndexPresent();
  await scenarioLastUnit();
  await scenarioMultiUnit();
  await scenarioCoupon();
  await scenarioDuplicateWebhook();
  await scenarioDoubleCollection();
  console.log(`\n${pass} passed, ${fail} failed`);
  await pool.end();
  process.exit(fail > 0 ? 1 : 0);
}
main().catch(async (e) => { console.error(e); await pool.end(); process.exit(1); });
