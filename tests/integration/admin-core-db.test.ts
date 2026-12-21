// Phase 6: Admin Core operations against a real PostgreSQL database, through the real Server Actions.
// Authorization runs against the database role; only the framework boundary (session, cache, redirect) is stubbed.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { bootPhase6, databaseUrl, sessionUser, type Phase6Context } from "../helpers/phase6-db";

describe("Phase 6 Admin Core operations (real database)", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, () => {
  let h: Phase6Context;
  let admin: string;
  let customer: string;
  let categoryId: string;
  let adminActions: typeof import("../../lib/actions/admin.actions");
  let ops: typeof import("../../lib/actions/admin-operations.actions");

  before(async () => {
    h = await bootPhase6();
    [adminActions, ops] = await Promise.all([import("../../lib/actions/admin.actions"), import("../../lib/actions/admin-operations.actions")]);
    admin = await h.makeUser("ADMIN");
    customer = await h.makeUser("USER");
    const state = await asAdmin(() => adminActions.createCategoryAction({}, form({ name: "Phase6 Cat", slug: `p6-cat-${h.suffix}`, description: "", status: "ACTIVE" })));
    assert.equal(state.success, true);
    const category = await h.prisma.category.findUniqueOrThrow({ where: { slug: `p6-cat-${h.suffix}` } });
    categoryId = category.id;
    h.created.categories.push(categoryId);
  });
  after(async () => { await h.cleanup(); });

  const form = (fields: Record<string, string>) => { const data = new FormData(); for (const [k, v] of Object.entries(fields)) data.set(k, v); return data; };
  const asAdmin = <T>(fn: () => Promise<T>) => sessionUser.run(admin, fn);
  const as = <T>(id: string | null, fn: () => Promise<T>) => sessionUser.run(id, fn);

  const variantJson = (over: Record<string, unknown> = {}) => ({ sku: `P6-${h.suffix}-${h.next()}`, name: "Default", price: "100.00", stock: 7, status: "ACTIVE", isDefault: true, ...over });
  const productForm = (slug: string, variants: unknown[], extra: Record<string, string> = {}) => form({
    name: `Product ${slug}`, slug, categoryId, brand: "Phase6", description: "A phase six test product description.",
    shortDescription: "", compareAtPrice: "", images: JSON.stringify(["/images/p6.jpg"]), price: "100.00", status: "ACTIVE", variants: JSON.stringify(variants), ...extra,
  });
  async function createProduct(slug: string, variants: unknown[], as_: string | null = admin) {
    try { await as(as_, () => adminActions.createProductAction({}, productForm(slug, variants))); }
    catch (error) { if (!(error instanceof Error) || error.message !== "NEXT_REDIRECT") throw error; return { redirected: true as const }; }
    return { redirected: false as const };
  }
  const trackProduct = async (slug: string) => {
    const product = await h.prisma.product.findUniqueOrThrow({ where: { slug }, include: { variants: true } });
    h.created.products.push(product.id); h.created.variants.push(...product.variants.map((v) => v.id));
    return product;
  };

  /* ============================== audit coverage ============================== */

  it("category creation writes a category.created audit event with the server-derived actor", async () => {
    const category = await h.prisma.category.findUniqueOrThrow({ where: { slug: `p6-cat-${h.suffix}` } });
    const events = await h.auditOf("Category", category.id);
    assert.deepEqual(events.map((e) => [e.action, e.actorId]), [["category.created", admin]]);
  });

  it("product creation is audited, ledgers its initial stock, and redirects on success", async () => {
    const slug = `p6-prod-${h.suffix}-a`;
    const result = await createProduct(slug, [variantJson({ stock: 7 }), variantJson({ stock: 0, isDefault: false, name: "Empty" })]);
    assert.equal(result.redirected, true);
    const product = await trackProduct(slug);
    assert.deepEqual((await h.auditOf("Product", product.id)).map((e) => [e.action, e.actorId]), [["product.created", admin]]);
    const stocked = product.variants.find((v) => v.stock === 7)!;
    const ledger = await h.prisma.inventoryTransaction.findMany({ where: { variantId: { in: product.variants.map((v) => v.id) } } });
    assert.equal(ledger.length, 1, "only the variant with stock gets a ledger entry");
    assert.deepEqual({ v: ledger[0].variantId, adj: ledger[0].adjustment, before: ledger[0].stockBefore, after: ledger[0].stockAfter, reason: ledger[0].reason, actor: ledger[0].actorId }, { v: stocked.id, adj: 7, before: 0, after: 7, reason: "RESTOCK", actor: admin });
  });

  it("updating a product with a new stocked variant ledgers that stock, and changed stock on an existing variant is ledgered as a correction", async () => {
    const slug = `p6-prod-${h.suffix}-b`;
    await createProduct(slug, [variantJson({ stock: 3 })]);
    const product = await trackProduct(slug);
    const existing = product.variants[0];
    const newVariant = variantJson({ stock: 4, isDefault: false, name: "Second" });
    const state = await asAdmin(() => adminActions.updateProductAction({}, productForm(slug, [
      { id: existing.id, sku: existing.sku, name: "Default", price: "100.00", stock: 5, status: "ACTIVE", isDefault: true }, newVariant,
    ], { id: product.id })));
    assert.equal(state.success, true, JSON.stringify(state));
    const after_ = await trackProduct(slug);
    const second = after_.variants.find((v) => v.sku === newVariant.sku.toUpperCase())!;
    const ledger = await h.prisma.inventoryTransaction.findMany({ where: { variantId: { in: after_.variants.map((v) => v.id) } }, orderBy: { createdAt: "asc" } });
    assert.deepEqual(ledger.map((l) => [l.variantId === second.id ? "new" : "old", l.adjustment, l.stockBefore, l.stockAfter, l.reason]).sort(), [["new", 4, 0, 4, "RESTOCK"], ["old", 2, 3, 5, "CORRECTION"], ["old", 3, 0, 3, "RESTOCK"]].sort());
    assert.ok((await h.auditOf("Product", product.id)).some((e) => e.action === "product.updated"));
  });

  it("archive and delete are audited; a demoted administrator can do neither", async () => {
    const slug = `p6-prod-${h.suffix}-c`;
    await createProduct(slug, [variantJson({ stock: 0 })]);
    const product = await trackProduct(slug);
    const demoted = await h.makeUser("USER");
    await as(demoted, () => adminActions.archiveProductAction(form({ id: product.id })));
    assert.equal((await h.prisma.product.findUniqueOrThrow({ where: { id: product.id } })).status, "ACTIVE");
    await asAdmin(() => adminActions.archiveProductAction(form({ id: product.id })));
    assert.equal((await h.prisma.product.findUniqueOrThrow({ where: { id: product.id } })).status, "ARCHIVED");
    await as(demoted, () => adminActions.deleteProductAction(form({ id: product.id })));
    assert.ok(await h.prisma.product.findUnique({ where: { id: product.id } }));
    await asAdmin(() => adminActions.deleteProductAction(form({ id: product.id })));
    assert.equal(await h.prisma.product.findUnique({ where: { id: product.id } }), null);
    assert.deepEqual((await h.auditOf("Product", product.id)).map((e) => e.action), ["product.created", "product.archived", "product.deleted"]);
  });

  it("a product with stock-ledger history cannot be hard-deleted: it is kept, nothing is audited as deleted, and no error escapes", async () => {
    const slug = `p6-prod-${h.suffix}-ledgered`;
    await createProduct(slug, [variantJson({ stock: 4 })]);
    const product = await trackProduct(slug);
    await asAdmin(() => adminActions.deleteProductAction(form({ id: product.id })));
    assert.ok(await h.prisma.product.findUnique({ where: { id: product.id } }));
    assert.equal(await h.prisma.productVariant.count({ where: { productId: product.id } }), 1);
    assert.equal((await h.auditOf("Product", product.id)).some((e) => e.action === "product.deleted"), false);
  });

  it("anonymous and customer sessions cannot create catalog records, and nothing is written", async () => {
    const before = await h.prisma.adminAuditEvent.count({ where: { action: { in: ["product.created", "category.created"] } } });
    for (const who of [null, customer]) {
      const slug = `p6-denied-${h.suffix}-${who ? "u" : "a"}`;
      await createProduct(slug, [variantJson()], who);
      assert.equal(await h.prisma.product.findUnique({ where: { slug } }), null);
      const state = await as(who, () => adminActions.createCategoryAction({}, form({ name: "Denied", slug: `${slug}-cat`, description: "", status: "ACTIVE" })));
      assert.deepEqual(state, { success: false, message: "Administrator access is required." });
      assert.equal(await h.prisma.category.findUnique({ where: { slug: `${slug}-cat` } }), null);
    }
    assert.equal(await h.prisma.adminAuditEvent.count({ where: { action: { in: ["product.created", "category.created"] } } }), before);
  });

  it("authorization comes BEFORE validation: a non-administrator who submits invalid input learns nothing about the form, only that access is required", async () => {
    const recon = await import("../../lib/actions/reconciliation.actions");
    const denied = { success: false, message: "Administrator access is required." };
    for (const who of [null, customer]) {
      assert.deepEqual(await as(who, () => adminActions.createCategoryAction({}, form({ name: "", slug: "", description: "", status: "" }))), denied);
      assert.deepEqual(await as(who, () => recon.recordRefundAction({}, form({ paymentId: "nope", amount: "-1" }))), denied);
      assert.deepEqual(await as(who, () => recon.closeReconciliationCaseAction({}, form({ caseId: "nope" }))), denied);
      assert.deepEqual(await as(who, () => recon.linkReconciliationCaseAction({}, form({ caseId: "nope" }))), denied);
      assert.deepEqual(await as(who, () => recon.startCaseReviewAction({}, form({ caseId: "nope" }))), denied);
      assert.deepEqual(await as(who, () => ops.adjustInventoryAction({}, form({ variantId: "nope", adjustment: "x" }))), { message: "Administrator access is required." });
      assert.deepEqual(await as(who, () => ops.saveCouponAction({}, form({ code: "" }))), { message: "Administrator access is required." });
    }
  });

  it("an audit failure rolls the product creation back (no unaudited catalog change)", async () => {
    const slug = `p6-prod-${h.suffix}-rollback`;
    await h.prisma.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION p6_fail_audit() RETURNS trigger AS $$ BEGIN IF NEW."action" = 'product.created' AND NEW."actorId" = '${admin}' THEN RAISE EXCEPTION 'audit blocked'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
    await h.prisma.$executeRawUnsafe(`CREATE TRIGGER p6_fail_audit_trg BEFORE INSERT ON "AdminAuditEvent" FOR EACH ROW EXECUTE FUNCTION p6_fail_audit()`);
    try {
      const outcome = await createProduct(slug, [variantJson()]).catch((e: unknown) => e);
      assert.equal((outcome as { redirected?: boolean }).redirected ?? false, false);
      assert.equal(await h.prisma.product.findUnique({ where: { slug } }), null, "the product insert was rolled back with the failed audit insert");
    } finally {
      await h.prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS p6_fail_audit_trg ON "AdminAuditEvent"`);
      await h.prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS p6_fail_audit()`);
    }
  });

  /* ============================== inventory ============================== */

  async function stockedVariant(stock: number) {
    const slug = `p6-inv-${h.suffix}-${h.next()}`;
    await createProduct(slug, [variantJson({ stock })]);
    const product = await trackProduct(slug);
    return { product, variant: product.variants[0] };
  }
  const adjust = (variantId: string, adjustment: number, as_: string | null = admin) =>
    as(as_, () => ops.adjustInventoryAction({}, form({ variantId, adjustment: String(adjustment), reason: "CORRECTION", note: "p6" })));

  it("inventory adjustment writes the ledger entry and audit event atomically and refuses negative stock", async () => {
    const { variant } = await stockedVariant(5);
    const ok = await adjust(variant.id, -3);
    assert.equal(ok.success, true);
    assert.equal((await h.prisma.productVariant.findUniqueOrThrow({ where: { id: variant.id } })).stock, 2);
    const refused = await adjust(variant.id, -3);
    assert.deepEqual(refused, { message: "This adjustment would make stock negative." });
    assert.equal((await h.prisma.productVariant.findUniqueOrThrow({ where: { id: variant.id } })).stock, 2);
    assert.equal((await h.auditOf("ProductVariant", variant.id)).filter((e) => e.action === "inventory.adjusted").length, 1);
    const denied = await adjust(variant.id, 10, customer);
    assert.deepEqual(denied, { message: "Administrator access is required." });
    assert.equal((await h.prisma.productVariant.findUniqueOrThrow({ where: { id: variant.id } })).stock, 2);
  });

  it("concurrent adjustments never lose an update: the stock equals the ledger and no ledger entry is missing", async () => {
    const { variant } = await stockedVariant(10);
    const results = await Promise.all(Array.from({ length: 8 }, () => adjust(variant.id, -1)));
    const succeeded = results.filter((r) => r.success).length;
    const stock = (await h.prisma.productVariant.findUniqueOrThrow({ where: { id: variant.id } })).stock;
    const ledger = await h.prisma.inventoryTransaction.findMany({ where: { variantId: variant.id, reason: "CORRECTION" } });
    assert.equal(stock, 10 - succeeded, "stock reflects exactly the successful adjustments");
    assert.equal(ledger.length, succeeded, "one ledger entry per successful adjustment");
    assert.ok(succeeded >= 1);
    assert.equal((await h.auditOf("ProductVariant", variant.id)).filter((e) => e.action === "inventory.adjusted").length, succeeded);
  });

  /* ============================== coupons ============================== */

  const couponForm = (code: string, over: Record<string, string> = {}) => form({ code, type: "PERCENTAGE", value: "10", minimumSubtotal: "0", startsAt: "", expiresAt: "", usageLimit: "", isActive: "on", ...over });

  it("coupons: create and update are audited, the usage limit cannot drop below current usage, and customers are refused", async () => {
    const code = `P6${h.suffix}`.toUpperCase();
    assert.equal((await asAdmin(() => ops.saveCouponAction({}, couponForm(code)))).success, true);
    const coupon = await h.prisma.coupon.findUniqueOrThrow({ where: { code } });
    h.created.coupons.push(coupon.id);
    await h.prisma.coupon.update({ where: { id: coupon.id }, data: { usedCount: 5 } });
    assert.deepEqual(await asAdmin(() => ops.saveCouponAction({}, couponForm(code, { id: coupon.id, usageLimit: "3" }))), { message: "Usage limit cannot be lower than current usage." });
    assert.equal((await asAdmin(() => ops.saveCouponAction({}, couponForm(code, { id: coupon.id, usageLimit: "9" })))).success, true);
    assert.deepEqual(await asAdmin(() => ops.saveCouponAction({}, couponForm(code))), { message: "This coupon code already exists." });
    assert.deepEqual(await as(customer, () => ops.saveCouponAction({}, couponForm(`X${code}`))), { message: "Administrator access is required." });
    assert.equal(await h.prisma.coupon.findUnique({ where: { code: `X${code}` } }), null);
    assert.deepEqual((await h.auditOf("Coupon", coupon.id)).map((e) => e.action), ["coupon.created", "coupon.updated"]);
  });

  /* ============================== orders: cancellation ============================== */

  async function orderWithItem(opts: { paymentStatus: "PENDING" | "PAID" | "AUTHORIZED" | "PARTIALLY_REFUNDED" | "REFUNDED" | "FAILED"; provider?: "PAYMOB" | "COD"; orderStatus?: "PENDING" | "CONFIRMED"; qty?: number }) {
    const { variant, product } = await stockedVariant(10);
    const made = await h.makeOrder({ status: opts.paymentStatus, provider: opts.provider ?? "PAYMOB", orderStatus: opts.orderStatus ?? "CONFIRMED", amount: "100.00" });
    // Reserve stock the way checkout does: the order holds `qty` units.
    const qty = opts.qty ?? 2;
    await h.prisma.productVariant.update({ where: { id: variant.id }, data: { stock: 10 - qty } });
    await h.prisma.orderItem.create({ data: { orderId: made.order.id, productId: product.id, categoryId, categoryName: "Phase6 Cat", variantId: variant.id, sku: variant.sku, productName: product.name, variantName: "Default", slug: product.slug, image: "/images/p6.jpg", unitPrice: "50.00", quantity: qty, lineTotal: (50 * qty).toFixed(2) } });
    return { ...made, variant, qty };
  }
  const setStatus = (orderId: string, status: string, as_: string | null = admin) => as(as_, () => adminActions.updateOrderStatusAction(form({ id: orderId, status })));
  const stockOf = async (variantId: string) => (await h.prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } })).stock;

  it("cancelling an unpaid order restores stock exactly once, even when requested twice concurrently", async () => {
    const { order, variant, qty } = await orderWithItem({ paymentStatus: "PENDING", provider: "COD", orderStatus: "PENDING" });
    await Promise.all([setStatus(order.id, "CANCELLED"), setStatus(order.id, "CANCELLED"), setStatus(order.id, "CANCELLED")]);
    assert.equal(await stockOf(variant.id), 10, `${qty} units come back once`);
    assert.equal((await h.prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status, "CANCELLED");
    const returns = await h.prisma.inventoryTransaction.findMany({ where: { variantId: variant.id, reason: "RETURN" } });
    assert.equal(returns.length, 1);
    assert.equal((await h.auditOf("Order", order.id)).filter((e) => e.action === "order.status_changed").length, 1);
    assert.equal((await h.prisma.payment.findFirstOrThrow({ where: { orderId: order.id } })).status, "CANCELLED");
    await setStatus(order.id, "CANCELLED");
    assert.equal(await stockOf(variant.id), 10, "a later repeat is a no-op");
  });

  it("an order with a PAID, AUTHORIZED or PARTIALLY_REFUNDED payment cannot be cancelled, and stock is untouched", async () => {
    for (const paymentStatus of ["PAID", "AUTHORIZED", "PARTIALLY_REFUNDED"] as const) {
      const { order, variant, qty } = await orderWithItem({ paymentStatus });
      await setStatus(order.id, "CANCELLED");
      assert.equal((await h.prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status, "CONFIRMED", paymentStatus);
      assert.equal(await stockOf(variant.id), 10 - qty, paymentStatus);
      assert.equal((await h.auditOf("Order", order.id)).length, 0);
    }
  });

  it("the cancel guard looks at EVERY payment of the order, not only the newest", async () => {
    const { order, variant, qty, payment } = await orderWithItem({ paymentStatus: "PAID" });
    // A newer failed attempt hides the paid one from a "latest payment only" check.
    await h.prisma.payment.create({ data: { orderId: order.id, provider: "PAYMOB", method: "ONLINE", status: "FAILED", amount: "100.00", currency: "EGP", idempotencyKey: randomUUID(), providerPaymentId: String(9_000_000 + h.next()), createdAt: new Date(Date.now() + 60_000) } });
    await setStatus(order.id, "CANCELLED");
    assert.equal((await h.prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status, "CONFIRMED");
    assert.equal(await stockOf(variant.id), 10 - qty);
    assert.equal((await h.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status, "PAID");
  });

  it("cancellation is never a refund: a REFUNDED payment may be cancelled, and cancelling never creates a refund record", async () => {
    const { order, payment } = await orderWithItem({ paymentStatus: "REFUNDED" });
    await setStatus(order.id, "CANCELLED");
    assert.equal(await h.prisma.paymentRefundRecord.count({ where: { paymentId: payment.id } }), 0);
    assert.equal((await h.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status, "REFUNDED");
    assert.equal(h.fetchCalls.length, 0);
  });

  it("customers and anonymous sessions cannot change order status", async () => {
    const { order } = await orderWithItem({ paymentStatus: "PENDING", provider: "COD", orderStatus: "PENDING" });
    await setStatus(order.id, "CONFIRMED", customer);
    await setStatus(order.id, "CONFIRMED", null);
    assert.equal((await h.prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status, "PENDING");
    assert.equal((await h.auditOf("Order", order.id)).length, 0);
  });

  /* ============================== COD collection ============================== */

  it("marking COD collected is idempotent under concurrency: one transition, one audit event, paidAt set once", async () => {
    const { order, payment } = await h.makeOrder({ status: "PENDING", provider: "COD", orderStatus: "DELIVERED", amount: "75.00" });
    await Promise.all(Array.from({ length: 5 }, () => asAdmin(() => ops.markCodCollectedAction(form({ orderId: order.id })))));
    const row = await h.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    assert.equal(row.status, "PAID");
    assert.ok(row.paidAt);
    const events = (await h.auditOf("Payment", payment.id)).filter((e) => e.action === "payment.cod_collected");
    assert.equal(events.length, 1);
    const paidAt = row.paidAt!.getTime();
    await asAdmin(() => ops.markCodCollectedAction(form({ orderId: order.id })));
    assert.equal((await h.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).paidAt!.getTime(), paidAt);
  });

  it("COD collection requires a delivered COD order and an administrator", async () => {
    const notDelivered = await h.makeOrder({ status: "PENDING", provider: "COD", orderStatus: "CONFIRMED", amount: "10.00" });
    await asAdmin(() => ops.markCodCollectedAction(form({ orderId: notDelivered.order.id })));
    assert.equal((await h.prisma.payment.findUniqueOrThrow({ where: { id: notDelivered.payment.id } })).status, "PENDING");
    const delivered = await h.makeOrder({ status: "PENDING", provider: "COD", orderStatus: "DELIVERED", amount: "10.00" });
    await as(customer, () => ops.markCodCollectedAction(form({ orderId: delivered.order.id })));
    await as(null, () => ops.markCodCollectedAction(form({ orderId: delivered.order.id })));
    assert.equal((await h.prisma.payment.findUniqueOrThrow({ where: { id: delivered.payment.id } })).status, "PENDING");
    const online = await h.makeOrder({ status: "PENDING", provider: "PAYMOB", orderStatus: "DELIVERED", amount: "10.00" });
    await asAdmin(() => ops.markCodCollectedAction(form({ orderId: online.order.id })));
    assert.equal((await h.prisma.payment.findUniqueOrThrow({ where: { id: online.payment.id } })).status, "PENDING");
  });

  it("a role demotion committed before the transaction takes its lock stops the mutation (in-transaction re-check)", async () => {
    const soonDemoted = await h.makeUser("ADMIN");
    const { order, payment } = await h.makeOrder({ status: "PENDING", provider: "COD", orderStatus: "DELIVERED", amount: "10.00" });
    await h.prisma.user.update({ where: { id: soonDemoted }, data: { role: "USER" } });
    await as(soonDemoted, () => ops.markCodCollectedAction(form({ orderId: order.id })));
    assert.equal((await h.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status, "PENDING");
  });
});
