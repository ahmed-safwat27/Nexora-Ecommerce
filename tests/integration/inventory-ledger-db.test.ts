// TASK-001 integration coverage: every order-driven stock mutation must have a
// matching InventoryTransaction, written atomically in the same transaction.
//
// These tests run the REAL server actions (`placeOrderAction`,
// `updateOrderStatusAction`) against a real PostgreSQL database; they do not
// re-implement the transaction logic. Only the framework boundary is stubbed:
// `server-only`, `next/cache` and `@/auth` (so the test can choose who is
// "signed in" per call). Skipped (not failed) when TEST_DATABASE_URL is unset,
// like the other tests in this directory.
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { after, before, describe, it } from "node:test";

const databaseUrl = process.env.TEST_DATABASE_URL;

type Prisma = InstanceType<typeof import("../../lib/generated/prisma/client").PrismaClient>;
type Actions = {
  placeOrderAction: typeof import("../../lib/actions/order.actions").placeOrderAction;
  updateOrderStatusAction: typeof import("../../lib/actions/admin.actions").updateOrderStatusAction;
  deductVariantStock: typeof import("../../lib/admin/inventory").deductVariantStock;
  deleteProductAction: typeof import("../../lib/actions/admin.actions").deleteProductAction;
};

const sessionUser = new AsyncLocalStorage<string>();

describe("inventory ledger integrity (order lifecycle)", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, () => {
  let prisma: Prisma;
  let pool: { end(): Promise<void> };
  let actions: Actions;
  const suffix = randomUUID().slice(0, 8);
  const created = { users: [] as string[], variants: [] as string[], products: [] as string[], categories: [] as string[], orders: [] as string[] };
  let adminId = "";
  let categoryId = "";
  let counter = 0;

  before(async () => {
    process.env.DATABASE_URL = databaseUrl;
    const req = createRequire(__filename);
    const stub = (id: string, exports: unknown) => { const file = id.startsWith(".") || path.isAbsolute(id) ? id : req.resolve(id); req.cache[file] = { id: file, filename: file, loaded: true, exports } as never; };
    stub("server-only", {});
    stub("next/cache", { revalidatePath() {}, updateTag() {}, revalidateTag() {}, unstable_cache: (fn: unknown) => fn, cacheTag() {}, cacheLife() {} });
    stub(path.resolve(__dirname, "../../auth.ts"), { auth: async () => { const id = sessionUser.getStore(); return id ? { user: { id } } : null; } });

    const [{ Pool }, { PrismaPg }, { PrismaClient }, order, admin, inventory] = await Promise.all([
      import("pg"), import("@prisma/adapter-pg"), import("../../lib/generated/prisma/client"),
      import("../../lib/actions/order.actions"), import("../../lib/actions/admin.actions"), import("../../lib/admin/inventory"),
    ]);
    const p = new Pool({ connectionString: databaseUrl, max: 8 });
    pool = p;
    prisma = new PrismaClient({ adapter: new PrismaPg(p) });
    actions = { placeOrderAction: order.placeOrderAction, updateOrderStatusAction: admin.updateOrderStatusAction, deductVariantStock: inventory.deductVariantStock, deleteProductAction: admin.deleteProductAction };
    adminId = (await prisma.user.create({ data: { email: `ledger-admin-${suffix}@example.com`, name: "Ledger Admin", role: "ADMIN" } })).id;
    created.users.push(adminId);
    categoryId = (await prisma.category.create({ data: { name: `Ledger ${suffix}`, slug: `ledger-${suffix}`, status: "ACTIVE" } })).id;
    created.categories.push(categoryId);
  });

  after(async () => {
    const variantIds = created.variants;
    await prisma.paymentEvent.deleteMany({ where: { payment: { orderId: { in: created.orders } } } });
    await prisma.payment.deleteMany({ where: { orderId: { in: created.orders } } });
    await prisma.order.deleteMany({ where: { id: { in: created.orders } } });
    await prisma.inventoryTransaction.deleteMany({ where: { variantId: { in: variantIds } } });
    await prisma.cart.deleteMany({ where: { userId: { in: created.users } } });
    await prisma.productVariant.deleteMany({ where: { id: { in: variantIds } } });
    await prisma.product.deleteMany({ where: { id: { in: created.products } } });
    await prisma.category.deleteMany({ where: { id: { in: created.categories } } });
    await prisma.notification.deleteMany({ where: { userId: { in: created.users } } });
    await prisma.adminAuditEvent.deleteMany({ where: { actorId: { in: created.users } } });
    await prisma.user.deleteMany({ where: { id: { in: created.users } } });
    await prisma.$disconnect();
    await pool.end();
  });

  async function makeVariant(stock: number) {
    const n = ++counter;
    const product = await prisma.product.create({ data: { name: `Ledger Product ${suffix}-${n}`, slug: `ledger-product-${suffix}-${n}`, description: "Ledger test", shortDescription: "Ledger test", brand: "Nexora", price: "100.00", status: "ACTIVE", categoryId } });
    created.products.push(product.id);
    const variant = await prisma.productVariant.create({ data: { productId: product.id, sku: `LEDGER-${suffix}-${n}`, name: "Default", price: "100.00", stock, status: "ACTIVE", isDefault: true } });
    created.variants.push(variant.id);
    return { product, variant };
  }

  async function makeCustomerWithCart(lines: Array<{ product: { id: string; name: string; slug: string }; variant: { id: string; sku: string; name: string; price: { toString(): string } }; quantity: number }>) {
    const n = ++counter;
    const user = await prisma.user.create({ data: { email: `ledger-cust-${suffix}-${n}@example.com`, name: "Ledger Customer", role: "USER" } });
    created.users.push(user.id);
    const items = lines.map((l) => ({ productId: l.product.id, variantId: l.variant.id, sku: l.variant.sku, variantName: l.variant.name, name: l.product.name, slug: l.product.slug, image: "/test.jpg", price: l.variant.price.toString(), quantity: l.quantity }));
    await prisma.cart.create({ data: { userId: user.id, sessionCartId: `ledger-session-${suffix}-${n}`, items, itemsPrice: "0.00", totalPrice: "0.00", shippingPrice: "0.00", taxPrice: "0.00", discountPrice: "0.00", currency: "EGP" } });
    return user.id;
  }

  async function placeOrder(userId: string): Promise<{ orderId?: string; error?: string }> {
    const form = new FormData();
    for (const [k, v] of Object.entries({ fullName: "Ledger Customer", address: "1 Test Street", city: "Giza", postalCode: "12345", country: "Egypt", phone: "+201000000000", paymentMethod: "COD", shippingMethod: "STANDARD", checkoutKey: randomUUID() })) form.set(k, v);
    try {
      const state = await sessionUser.run(userId, () => actions.placeOrderAction({}, form));
      return { error: state.error ?? "no redirect" };
    } catch (error) {
      const digest = (error as { digest?: string }).digest ?? "";
      const match = /^NEXT_REDIRECT;[^;]*;\/order\/([0-9a-f-]{36})/.exec(digest);
      if (!match) throw error;
      created.orders.push(match[1]);
      return { orderId: match[1] };
    }
  }

  async function cancelOrder(orderId: string) {
    const form = new FormData();
    form.set("id", orderId);
    form.set("status", "CANCELLED");
    await sessionUser.run(adminId, () => actions.updateOrderStatusAction(form));
  }

  const stockOf = async (variantId: string) => (await prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } })).stock;
  const ledgerOf = (variantId: string) => prisma.inventoryTransaction.findMany({ where: { variantId }, orderBy: { createdAt: "asc" } });

  // Temporarily makes the ledger INSERT fail in the database for one variant
  // (and optionally one reason), simulating a failure of the ledger write.
  async function failLedgerInserts(variantId: string, reason?: string) {
    const name = `test_force_ledger_failure_${randomUUID().slice(0, 8)}`;
    const predicate = reason ? `("variantId" <> '${variantId}'::uuid OR "reason" <> '${reason}')` : `("variantId" <> '${variantId}'::uuid)`;
    await prisma.$executeRawUnsafe(`ALTER TABLE "InventoryTransaction" ADD CONSTRAINT ${name} CHECK ${predicate} NOT VALID`);
    return () => prisma.$executeRawUnsafe(`ALTER TABLE "InventoryTransaction" DROP CONSTRAINT ${name}`);
  }

  it("types: the helpers reject a non-transaction client at compile time", () => {
    // Never invoked. `npm run typecheck` fails if the @ts-expect-error below stops being an error,
    // i.e. if the helpers ever start accepting the root client again.
    const compileTimeOnly = (root: Prisma) => {
      // @ts-expect-error a root PrismaClient is not a transaction client
      return actions.deductVariantStock(root, { variantId: "", productId: "", quantity: 1, actorId: "", reason: "SALE" });
    };
    assert.equal(typeof compileTimeOnly, "function");
  });

  it("A: a successful order decrements stock and writes exactly one SALE ledger entry", async () => {
    const { product, variant } = await makeVariant(10);
    const userId = await makeCustomerWithCart([{ product, variant, quantity: 3 }]);
    const { orderId, error } = await placeOrder(userId);
    assert.ok(orderId, `order should be created, got error: ${error}`);
    assert.equal(await stockOf(variant.id), 7);
    const ledger = await ledgerOf(variant.id);
    assert.equal(ledger.length, 1);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    assert.deepEqual(
      { adjustment: ledger[0].adjustment, stockBefore: ledger[0].stockBefore, stockAfter: ledger[0].stockAfter, reason: ledger[0].reason, actorId: ledger[0].actorId },
      { adjustment: -3, stockBefore: 10, stockAfter: 7, reason: "SALE", actorId: userId },
    );
    assert.ok(ledger[0].note?.includes(order.orderNumber), "ledger note identifies the order");
  });

  it("B: insufficient stock fails the order, leaves stock untouched and writes no ledger entry", async () => {
    const { product, variant } = await makeVariant(5);
    const userId = await makeCustomerWithCart([{ product, variant, quantity: 3 }]);
    await prisma.productVariant.update({ where: { id: variant.id }, data: { stock: 2 } }); // someone else bought it meanwhile
    const { orderId, error } = await placeOrder(userId);
    assert.equal(orderId, undefined);
    assert.match(error ?? "", /only has 2 available|became unavailable/, "failed because of stock, not for another reason");
    assert.equal(await stockOf(variant.id), 2);
    assert.equal((await ledgerOf(variant.id)).length, 0);
    assert.equal(await prisma.order.count({ where: { userId } }), 0);
    assert.equal((await prisma.cart.findUniqueOrThrow({ where: { userId } })).items.length, 1, "cart is not cleared");
  });

  it("B2: the atomic guard itself refuses to oversell and records nothing (bypassing the pre-check)", async () => {
    const { product, variant } = await makeVariant(1);
    const result = await prisma.$transaction((tx) => actions.deductVariantStock(tx, { variantId: variant.id, productId: product.id, quantity: 2, actorId: adminId, reason: "SALE" }));
    assert.equal(result, null);
    assert.equal(await stockOf(variant.id), 1);
    assert.equal((await ledgerOf(variant.id)).length, 0);
  });

  it("C: if the ledger write fails, the stock decrement and the order roll back together", async () => {
    const { product, variant } = await makeVariant(10);
    const userId = await makeCustomerWithCart([{ product, variant, quantity: 4 }]);
    const restore = await failLedgerInserts(variant.id);
    try {
      const { orderId, error } = await placeOrder(userId);
      assert.equal(orderId, undefined);
      assert.match(error ?? "", /Unable to create your order/, "failed because the ledger insert failed");
    } finally { await restore(); }
    assert.equal(await stockOf(variant.id), 10, "stock rolled back");
    assert.equal((await ledgerOf(variant.id)).length, 0);
    assert.equal(await prisma.order.count({ where: { userId } }), 0, "order rolled back");
    assert.equal((await prisma.cart.findUniqueOrThrow({ where: { userId } })).items.length, 1, "cart not cleared");
    // Once the fault is gone the very same cart checks out normally.
    const retry = await placeOrder(userId);
    assert.ok(retry.orderId);
    assert.equal(await stockOf(variant.id), 6);
    assert.equal((await ledgerOf(variant.id)).length, 1);
  });

  it("D: cancelling an order restores stock and writes exactly one RETURN ledger entry", async () => {
    const { product, variant } = await makeVariant(10);
    const userId = await makeCustomerWithCart([{ product, variant, quantity: 3 }]);
    const { orderId } = await placeOrder(userId);
    assert.ok(orderId);
    await cancelOrder(orderId);
    assert.equal(await stockOf(variant.id), 10);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    assert.equal(order.status, "CANCELLED");
    const ledger = await ledgerOf(variant.id);
    assert.deepEqual(ledger.map((l) => [l.reason, l.adjustment, l.stockBefore, l.stockAfter]), [["SALE", -3, 10, 7], ["RETURN", 3, 7, 10]]);
    assert.equal(ledger[1].actorId, adminId);
    assert.ok(ledger[1].note?.includes(order.orderNumber));
  });

  it("D2: if the ledger write fails during cancellation, the status change and restock roll back", async () => {
    const { product, variant } = await makeVariant(10);
    const userId = await makeCustomerWithCart([{ product, variant, quantity: 3 }]);
    const { orderId } = await placeOrder(userId);
    assert.ok(orderId);
    const restore = await failLedgerInserts(variant.id, "RETURN");
    try { await assert.rejects(cancelOrder(orderId)); } finally { await restore(); }
    assert.equal(await stockOf(variant.id), 7, "no restock without a ledger entry");
    assert.equal((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status, "CONFIRMED");
    assert.equal((await ledgerOf(variant.id)).length, 1, "only the original SALE entry exists");
    await cancelOrder(orderId); // retry succeeds once the fault is gone
    assert.equal(await stockOf(variant.id), 10);
    assert.equal((await ledgerOf(variant.id)).length, 2);
  });

  it("E: cancelling twice (sequentially or concurrently) never restores stock a second time", async () => {
    const { product, variant } = await makeVariant(10);
    const userId = await makeCustomerWithCart([{ product, variant, quantity: 3 }]);
    const { orderId } = await placeOrder(userId);
    assert.ok(orderId);
    await cancelOrder(orderId);
    await cancelOrder(orderId);
    assert.equal(await stockOf(variant.id), 10);
    assert.equal((await ledgerOf(variant.id)).filter((l) => l.reason === "RETURN").length, 1);

    // Two simultaneous cancellations of a fresh order: exactly one wins the status claim.
    const second = await makeVariant(10);
    const user2 = await makeCustomerWithCart([{ product: second.product, variant: second.variant, quantity: 4 }]);
    const order2 = await placeOrder(user2);
    assert.ok(order2.orderId);
    await Promise.allSettled([cancelOrder(order2.orderId), cancelOrder(order2.orderId), cancelOrder(order2.orderId)]);
    assert.equal(await stockOf(second.variant.id), 10);
    assert.equal((await ledgerOf(second.variant.id)).filter((l) => l.reason === "RETURN").length, 1);
  });

  it("E2: an order with an authorised/paid payment is not cancellable, so nothing is restocked or ledgered", async () => {
    const { product, variant } = await makeVariant(10);
    const userId = await makeCustomerWithCart([{ product, variant, quantity: 2 }]);
    const { orderId } = await placeOrder(userId);
    assert.ok(orderId);
    await prisma.payment.updateMany({ where: { orderId }, data: { status: "PAID" } });
    await cancelOrder(orderId);
    assert.equal((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status, "CONFIRMED");
    assert.equal(await stockOf(variant.id), 8);
    assert.equal((await ledgerOf(variant.id)).length, 1);
  });

  it("F: an order with several variants mutates and ledgers each variant correctly, and cancels each back", async () => {
    const a = await makeVariant(10), b = await makeVariant(20), c = await makeVariant(5);
    const userId = await makeCustomerWithCart([{ ...a, quantity: 2 }, { ...b, quantity: 7 }, { ...c, quantity: 5 }]);
    const { orderId } = await placeOrder(userId);
    assert.ok(orderId);
    for (const [v, before, qty] of [[a.variant, 10, 2], [b.variant, 20, 7], [c.variant, 5, 5]] as const) {
      assert.equal(await stockOf(v.id), before - qty);
      const ledger = await ledgerOf(v.id);
      assert.equal(ledger.length, 1);
      assert.deepEqual([ledger[0].reason, ledger[0].adjustment, ledger[0].stockBefore, ledger[0].stockAfter], ["SALE", -qty, before, before - qty]);
    }
    await cancelOrder(orderId);
    for (const [v, before, qty] of [[a.variant, 10, 2], [b.variant, 20, 7], [c.variant, 5, 5]] as const) {
      assert.equal(await stockOf(v.id), before);
      const ledger = await ledgerOf(v.id);
      assert.deepEqual(ledger.map((l) => [l.reason, l.adjustment]), [["SALE", -qty], ["RETURN", qty]]);
    }
  });

  it("F2: one failing line rolls back every earlier line's stock change and ledger entry", async () => {
    const a = await makeVariant(10), b = await makeVariant(10);
    const userId = await makeCustomerWithCart([{ ...a, quantity: 2 }, { ...b, quantity: 3 }]);
    const restore = await failLedgerInserts(b.variant.id);
    try {
      const failed = await placeOrder(userId);
      assert.equal(failed.orderId, undefined);
      assert.match(failed.error ?? "", /Unable to create your order/, "failed because the ledger insert failed");
    } finally { await restore(); }
    assert.equal(await stockOf(a.variant.id), 10);
    assert.equal(await stockOf(b.variant.id), 10);
    assert.equal((await ledgerOf(a.variant.id)).length + (await ledgerOf(b.variant.id)).length, 0);
  });

  it("G: concurrent checkouts never oversell and stock always equals the sum of ledger entries", async () => {
    const { product, variant } = await makeVariant(3);
    const buyers = await Promise.all(Array.from({ length: 8 }, () => makeCustomerWithCart([{ product, variant, quantity: 1 }])));
    const results = await Promise.all(buyers.map((id) => placeOrder(id)));
    const succeeded = results.filter((r) => r.orderId).length;
    assert.ok(succeeded >= 1 && succeeded <= 3, `expected 1..3 successful orders, got ${succeeded}`);
    const finalStock = await stockOf(variant.id);
    assert.equal(finalStock, 3 - succeeded);
    assert.ok(finalStock >= 0);
    const ledger = await ledgerOf(variant.id);
    assert.equal(ledger.length, succeeded, "exactly one SALE entry per successful order");
    assert.equal(ledger.reduce((sum, l) => sum + l.adjustment, 0), finalStock - 3);
    assert.equal(await prisma.order.count({ where: { userId: { in: buyers } } }), succeeded);
  });

  it("G2: the conditional guard alone lets exactly one of many parallel deductions take the last unit", async () => {
    const { product, variant } = await makeVariant(1);
    const attempts = await Promise.all(Array.from({ length: 6 }, () => prisma.$transaction((tx) => actions.deductVariantStock(tx, { variantId: variant.id, productId: product.id, quantity: 1, actorId: adminId, reason: "SALE" }))));
    assert.equal(attempts.filter(Boolean).length, 1);
    assert.equal(await stockOf(variant.id), 0);
    assert.equal((await ledgerOf(variant.id)).length, 1);
  });

  it("H: deleting a product that has ledger history never destroys that history", async () => {
    const { product, variant } = await makeVariant(10);
    const userId = await makeCustomerWithCart([{ product, variant, quantity: 3 }]);
    assert.ok((await placeOrder(userId)).orderId);
    const form = new FormData();
    form.set("id", product.id);
    // Known limitation (see CHECKPOINT_TASK_001.md): the delete is rejected by the
    // InventoryTransaction -> ProductVariant ON DELETE RESTRICT foreign key and the action does not
    // catch it. This test pins only the invariant that matters: nothing is lost either way.
    await sessionUser.run(adminId, async () => { try { await actions.deleteProductAction(form); } catch { /* expected: FK restriction, see above */ } });
    assert.ok(await prisma.product.findUnique({ where: { id: product.id } }), "product still exists");
    assert.equal(await stockOf(variant.id), 7);
    assert.equal((await ledgerOf(variant.id)).length, 1, "ledger history intact");
    assert.equal(await prisma.adminAuditEvent.count({ where: { resourceType: "Product", resourceId: product.id, action: "product.deleted" } }), 0, "rolled back, no deletion audit event");
  });
});
