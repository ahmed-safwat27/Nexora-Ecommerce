// Phase 3 integration coverage: checkout price trust boundary + coupon
// concurrency, against a real PostgreSQL database. Skipped (not failed)
// when TEST_DATABASE_URL is unset, matching tests/integration/commerce-db.test.ts.
//
// NOTE ON ENVIRONMENT: as of this phase, `prisma generate` cannot run in
// the CI/dev sandbox used to author this test because it needs to download
// the schema-engine binary from binaries.prisma.sh, which is not reachable
// from this environment. That means `../../lib/generated/prisma/client`
// does not exist here and this file could not be executed in this session.
// It is written to run wherever `npm install` can complete normally (i.e.
// once binaries.prisma.sh is reachable, or the generated client is
// otherwise produced). See the Phase 3 report for the raw-SQL evidence
// (scripts/phase3-concurrency-check.mjs) gathered as a substitute in the
// meantime.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { it } from "node:test";
import { moneyToCents } from "../../lib/commerce/money";

const databaseUrl = process.env.TEST_DATABASE_URL;

it("checkout ignores a manipulated client-side price and uses the trusted DB price", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, async () => {
  // `server-only` throws outside a Next.js server bundle; stub it the same way the sibling
  // integration tests do, and point the app's own Prisma client at the isolated test database.
  process.env.DATABASE_URL = databaseUrl;
  const req = createRequire(__filename);
  const serverOnly = req.resolve("server-only");
  req.cache[serverOnly] = { id: serverOnly, filename: serverOnly, loaded: true, exports: {} } as never;
  const [{ Pool }, { PrismaPg }, { PrismaClient }, { buildTrustedCheckoutSummary }] = await Promise.all([
    import("pg"),
    import("@prisma/adapter-pg"),
    import("../../lib/generated/prisma/client"),
    import("../../lib/commerce/checkout"),
  ]);
  const pool = new Pool({ connectionString: databaseUrl, max: 4 });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  const suffix = randomUUID().slice(0, 8);
  let userId = "", categoryId = "", productId = "", variantId = "", cartId = "";
  try {
    const user = await prisma.user.create({ data: { email: `phase3-price-${suffix}@example.com`, name: "Phase 3", role: "USER" } });
    userId = user.id;
    const category = await prisma.category.create({ data: { name: `Test ${suffix}`, slug: `test-${suffix}`, status: "ACTIVE" } });
    categoryId = category.id;
    const product = await prisma.product.create({ data: { name: `Product ${suffix}`, slug: `product-${suffix}`, description: "Integration product", shortDescription: "Integration product", brand: "Nexora", price: "100.00", status: "ACTIVE", categoryId } });
    productId = product.id;
    // Real price in the database is 100.00.
    const variant = await prisma.productVariant.create({ data: { productId, sku: `TEST-${suffix}`, name: "Default", price: "100.00", stock: 10, status: "ACTIVE", isDefault: true } });
    variantId = variant.id;

    // A malicious/tampered client persists a cart item claiming a price of
    // 1.00 instead of the real 100.00. This mirrors what an attacker who
    // bypassed the UI (direct API call, tampered request) could write to
    // the Cart.items JSON column, since that column has no server-side
    // price validation of its own — only buildTrustedCheckoutSummary,
    // called at checkout time, is supposed to correct it.
    const manipulatedItem = { productId, variantId, sku: variant.sku, variantName: variant.name, name: product.name, slug: product.slug, image: "/test.jpg", price: "1.00", quantity: 1 };
    const cart = await prisma.cart.create({ data: { userId, sessionCartId: `session-${suffix}`, items: [manipulatedItem], itemsPrice: "1.00", totalPrice: "1.00", shippingPrice: "0.00", taxPrice: "0.00", discountPrice: "0.00", currency: "EGP" } });
    cartId = cart.id;

    const summary = await buildTrustedCheckoutSummary(userId);

    // The trusted summary must reflect the real DB price (100.00), not the
    // manipulated client price (1.00), for both the line item and the
    // order subtotal — and must flag that a change occurred.
    // Prisma's Decimal#toString() drops trailing zeros ("100"), so compare the amount, not its spelling.
    assert.equal(moneyToCents(summary.items[0].price), 10000);
    assert.equal(summary.items[0].lineTotal, "100.00");
    assert.equal(summary.subtotal, "100.00");
    assert.ok(summary.changes.length > 0, "expected a price-change warning to be recorded");

    // rejectChanges: true is what createOrder() actually uses — it must
    // refuse to check out at all when the trusted price disagrees with
    // what the client/cart claimed, rather than silently substituting it.
    await assert.rejects(
      buildTrustedCheckoutSummary(userId, { rejectChanges: true }),
      (error: unknown) => error instanceof Error && "code" in error && (error as { code: string }).code === "PRICE_CHANGED",
    );
  } finally {
    if (cartId) await prisma.cart.delete({ where: { id: cartId } }).catch(() => {});
    if (variantId) await prisma.productVariant.delete({ where: { id: variantId } }).catch(() => {});
    if (productId) await prisma.product.delete({ where: { id: productId } }).catch(() => {});
    if (categoryId) await prisma.category.delete({ where: { id: categoryId } }).catch(() => {});
    if (userId) await prisma.user.delete({ where: { id: userId } }).catch(() => {});
    await prisma.$disconnect();
    await pool.end();
  }
});

it("coupon usageLimit=1 is never exceeded under concurrent redemption", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, async () => {
  const [{ Pool }, { PrismaPg }, { PrismaClient }] = await Promise.all([
    import("pg"),
    import("@prisma/adapter-pg"),
    import("../../lib/generated/prisma/client"),
  ]);
  const pool = new Pool({ connectionString: databaseUrl, max: 8 });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  const suffix = randomUUID().slice(0, 8);
  const code = `PHASE3-${suffix}`;
  try {
    const coupon = await prisma.coupon.create({ data: { code, type: "PERCENTAGE", value: "10", minimumSubtotal: "0", usageLimit: 1, usedCount: 0, isActive: true } });
    // Mirrors the exact conditional update used in lib/actions/order.actions.ts createOrder().
    const claim = () => prisma.coupon.updateMany({ where: { id: coupon.id, usedCount: 0, isActive: true, OR: [{ usageLimit: null }, { usageLimit: { gt: 0 } }] }, data: { usedCount: { increment: 1 } } });
    const results = await Promise.all([claim(), claim(), claim(), claim(), claim()]);
    const successCount = results.filter((r) => r.count === 1).length;
    assert.equal(successCount, 1, "exactly one of five concurrent redemptions should succeed");
    const final = await prisma.coupon.findUniqueOrThrow({ where: { id: coupon.id } });
    assert.equal(final.usedCount, 1);
  } finally {
    await prisma.coupon.deleteMany({ where: { code } });
    await prisma.$disconnect();
    await pool.end();
  }
});
