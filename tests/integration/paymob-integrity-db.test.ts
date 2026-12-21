// Phase 5.1: callback integrity against a real PostgreSQL database: unsigned refund amounts, unsigned merchant references,
// integration ids, cross-customer isolation, child transactions, the cancelled-payment view and the no-reference return.
//
// WHAT IS REAL: Prisma, PostgreSQL (real transactions, the real partial unique index, genuinely parallel connections),
// the real `placeOrderAction` / `retryPaymobPaymentAction`, the real Paymob provider (request building, HMAC
// verification), the real webhook route handler, the real event processor and the real return page.
// WHAT IS SIMULATED: only the framework boundary (`server-only`, `next/cache`, `@/auth`) and the network call to Paymob
// (`globalThis.fetch` is replaced by a recorder). Callbacks are signed here with the test HMAC secret, exactly the way
// Paymob signs them. NOTHING HERE IS A REAL PAYMOB SANDBOX TRANSACTION and nothing proves browser behavior.
// Skipped when TEST_DATABASE_URL is unset; every migration must be applied.
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { after, before, describe, it } from "node:test";

const databaseUrl = process.env.TEST_DATABASE_URL;
const HMAC_SECRET = "hmac_test_phase5";

type PrismaClientT = InstanceType<typeof import("../../lib/generated/prisma/client").PrismaClient>;
type OrderActions = typeof import("../../lib/actions/order.actions");
type Utils = typeof import("../../lib/payments/providers/paymob-utils");

const sessionUser = new AsyncLocalStorage<string | null>();
const realFetch = globalThis.fetch;
const realConsoleError = console.error;
const realConsoleInfo = console.info;

describe("Phase 5.1 callback integrity (real database)", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, () => {
  let prisma: PrismaClientT;
  let pool: { end(): Promise<void> };
  let orderActions: OrderActions;
  let utils: Utils;
  let route: typeof import("../../app/api/payments/paymob/webhook/route");
  let returnPage: typeof import("../../app/(root)/payment/paymob/return/page");
  let view: typeof import("../../lib/payments/online-payment-action");
  let money: typeof import("../../lib/commerce/money");

  const suffix = randomUUID().slice(0, 8);
  let counter = 0;
  let txn = 700_000;
  const created = { users: [] as string[], products: [] as string[], variants: [] as string[], categories: [] as string[] };

  // ---- the simulated Paymob endpoint ---------------------------------------------------------------
  type PaymobCall = { url: string; body: string };
  const paymobCalls: PaymobCall[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    paymobCalls.push({ url: String(input), body: typeof init?.body === "string" ? init.body : "" });
    return new Response(JSON.stringify({ id: `pi_${++counter}`, client_secret: `cs_${suffix}_${counter}`, intention_order_id: Number(`${900 + (counter % 90)}${Date.now() % 100000}${counter}`) }), { status: 201, headers: { "Content-Type": "application/json" } });
  };

  // ---- captured logs (to prove that nothing sensitive is logged and that reconciliation is loud) ----
  const errorLog: Array<[string, unknown]> = [];
  const infoLog: Array<[string, unknown]> = [];

  before(async () => {
    process.env.DATABASE_URL = databaseUrl;
    Object.assign(process.env, {
      PAYMENT_PROVIDER: "PAYMOB", PAYMOB_BASE_URL: "https://accept.paymob.test", PAYMOB_SECRET_KEY: "sk_test_phase5_secret", PAYMOB_PUBLIC_KEY: "pk_test_phase5",
      PAYMOB_HMAC_SECRET: HMAC_SECRET, PAYMOB_INTEGRATION_ID: "424242",
    });
    const req = createRequire(__filename);
    const stub = (id: string, exports: unknown) => {
      const file = id.startsWith(".") || path.isAbsolute(id) ? id : req.resolve(id);
      req.cache[file] = { id: file, filename: file, loaded: true, exports } as never;
    };
    stub("server-only", {});
    stub("next/cache", { revalidatePath() {}, updateTag() {}, revalidateTag() {}, unstable_cache: (fn: unknown) => fn, cacheTag() {}, cacheLife() {} });
    stub(path.resolve(__dirname, "../../auth.ts"), { auth: async () => { const id = sessionUser.getStore(); return id ? { user: { id } } : null; } });
    const [{ Pool }, { PrismaPg }, { PrismaClient }, orderModule, utilsModule, routeModule, pageModule, viewModule, moneyModule] = await Promise.all([
      import("pg"), import("@prisma/adapter-pg"), import("../../lib/generated/prisma/client"),
      import("../../lib/actions/order.actions"), import("../../lib/payments/providers/paymob-utils"),
      import("../../app/api/payments/paymob/webhook/route"), import("../../app/(root)/payment/paymob/return/page"),
      import("../../lib/payments/online-payment-action"), import("../../lib/commerce/money"),
    ]);
    const p = new Pool({ connectionString: databaseUrl, max: 12 });
    pool = p;
    prisma = new PrismaClient({ adapter: new PrismaPg(p) });
    orderActions = orderModule; utils = utilsModule; route = routeModule; returnPage = pageModule; view = viewModule; money = moneyModule;
    created.categories.push((await prisma.category.create({ data: { name: `Paymob ${suffix}`, slug: `paymob-${suffix}`, status: "ACTIVE" } })).id);
    globalThis.fetch = fakeFetch;
    console.error = (...args: unknown[]) => { errorLog.push([String(args[0]), args[1]]); };
    console.info = (...args: unknown[]) => { infoLog.push([String(args[0]), args[1]]); };
  });

  after(async () => {
    globalThis.fetch = realFetch;
    console.error = realConsoleError;
    console.info = realConsoleInfo;
    const orderIds = (await prisma.order.findMany({ where: { userId: { in: created.users } }, select: { id: true } })).map((order) => order.id);
    await prisma.paymentEvent.deleteMany({ where: { payment: { orderId: { in: orderIds } } } });
    // Phase 6: callbacks that are authenticated but not applied become reconciliation cases that reference the payment (Restrict).
    const ownPaymentIds = (await prisma.payment.findMany({ where: { orderId: { in: orderIds } }, select: { id: true } })).map((p) => p.id);
    await prisma.paymentRefundRecord.deleteMany({ where: { paymentId: { in: ownPaymentIds } } });
    await prisma.paymentRefundOperation.deleteMany({ where: { paymentId: { in: ownPaymentIds } } });
    await prisma.paymentReconciliationCase.deleteMany({ where: { paymentId: { in: ownPaymentIds } } });
    await prisma.payment.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
    await prisma.inventoryTransaction.deleteMany({ where: { variantId: { in: created.variants } } });
    await prisma.cart.deleteMany({ where: { userId: { in: created.users } } });
    await prisma.productVariant.deleteMany({ where: { id: { in: created.variants } } });
    await prisma.product.deleteMany({ where: { id: { in: created.products } } });
    await prisma.category.deleteMany({ where: { id: { in: created.categories } } });
    await prisma.notification.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.notification.deleteMany({ where: { userId: { in: created.users } } });
    await prisma.user.deleteMany({ where: { id: { in: created.users } } });
    await prisma.$disconnect();
    await pool.end();
  });

  // ---- helpers -------------------------------------------------------------------------------------
  async function makeUser(label: string) {
    const n = ++counter;
    const user = await prisma.user.create({ data: { email: `p5-${label}-${suffix}-${n}@example.com`, name: `P5 ${label} ${n}`, role: "USER" } });
    created.users.push(user.id);
    return user.id;
  }

  async function cartFor(userId: string, quantity = 1) {
    const n = ++counter;
    const product = await prisma.product.create({ data: { name: `P5 Product ${suffix}-${n}`, slug: `p5-product-${suffix}-${n}`, description: "Phase 5 test", shortDescription: "Phase 5 test", brand: "Nexora", price: "100.00", categoryId: created.categories[0], status: "ACTIVE" } });
    created.products.push(product.id);
    const variant = await prisma.productVariant.create({ data: { productId: product.id, sku: `P5-${suffix}-${n}`, name: "Default", price: "100.00", stock: 5, status: "ACTIVE", isDefault: true } });
    created.variants.push(variant.id);
    const items = [{ productId: product.id, variantId: variant.id, sku: variant.sku, variantName: variant.name, name: product.name, slug: product.slug, image: "/test.jpg", price: variant.price.toString(), quantity }];
    const existing = await prisma.cart.findFirst({ where: { userId } });
    if (existing) await prisma.cart.update({ where: { id: existing.id }, data: { items } });
    else await prisma.cart.create({ data: { userId, sessionCartId: `p5-session-${suffix}-${++counter}`, itemsPrice: "0.00", totalPrice: "0.00", shippingPrice: "0.00", taxPrice: "0.00", discountPrice: "0.00", currency: "EGP", items } });
    return { variantId: variant.id };
  }
  const stockOf = async (variantId: string) => (await prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } })).stock;

  const FORM = { fullName: "Nora Ali", address: "12 Tahrir St", city: "Cairo", postalCode: "11511", country: "مصر", phone: "+201001234567" };
  async function submit(userId: string, fields: Record<string, string>) {
    const form = new FormData();
    for (const [k, v] of Object.entries({ paymentMethod: "PAYMOB", shippingMethod: "STANDARD", checkoutKey: randomUUID(), ...FORM, ...fields })) form.set(k, v);
    try { return { state: await sessionUser.run(userId, () => orderActions.placeOrderAction({}, form)), redirectTo: undefined as string | undefined }; }
    catch (error) {
      const digest = (error as { digest?: string }).digest ?? "";
      const match = /^NEXT_REDIRECT;[^;]*;([^;]+);/.exec(digest);
      if (!match) throw error;
      return { state: undefined, redirectTo: match[1] };
    }
  }

  /** A signed-in customer with a cart, who pays online. Returns the committed order, its payment and where they were sent. */
  async function placeOnline(fields: Record<string, string> = {}, userId?: string) {
    const customer = userId ?? await makeUser("online");
    const cart = await cartFor(customer);
    const checkoutKey = randomUUID();
    const placed = await submit(customer, { checkoutKey, ...fields });
    const order = await prisma.order.findUnique({ where: { userId_checkoutKey: { userId: customer, checkoutKey } }, include: { payments: { orderBy: { createdAt: "asc" } } } });
    return { userId: customer, cart, checkoutKey, placed, order: order!, payment: order?.payments[0] };
  }

  const cents = (order: { totalPrice: { toFixed(n: number): string } }) => money.moneyToCents(order.totalPrice.toFixed(2));
  function transaction(order: { orderNumber: string; totalPrice: { toFixed(n: number): string } }, payment: { providerPaymentId: string | null }, over: Record<string, unknown> = {}) {
    return {
      amount_cents: cents(order), created_at: "2026-12-05T10:00:00.000000", currency: "EGP", error_occured: false, has_parent_transaction: false, id: ++txn,
      integration_id: 424242, is_3d_secure: true, is_auth: false, is_capture: false, is_refunded: false, is_standalone_payment: true, is_voided: false,
      order: { id: Number(payment.providerPaymentId), merchant_order_id: order.orderNumber }, owner: 1, pending: false,
      source_data: { pan: "2346", sub_type: "MasterCard", type: "card" }, success: true, ...over,
    };
  }
  const sign = (obj: unknown) => createHmac("sha512", HMAC_SECRET).update(utils.canonicalPaymobHmac(obj)).digest("hex");
  async function deliver(obj: unknown, options: { hmac?: string | null; type?: string; contentType?: string | null; raw?: BodyInit; headers?: Record<string, string> } = {}) {
    const hmac = options.hmac === undefined ? sign(obj) : options.hmac;
    const url = `https://shop.test/api/payments/paymob/webhook${hmac === null ? "" : `?hmac=${hmac}`}`;
    const headers: Record<string, string> = { ...(options.contentType === null ? {} : { "content-type": options.contentType ?? "application/json" }), ...options.headers };
    const response = await route.POST(new Request(url, { method: "POST", headers, body: options.raw ?? JSON.stringify({ type: options.type ?? "TRANSACTION", obj }) }));
    return { status: response.status, json: await response.json() as { accepted?: boolean; result?: string; error?: string } };
  }

  const reload = (orderId: string) => prisma.order.findUniqueOrThrow({ where: { id: orderId }, include: { payments: { orderBy: { createdAt: "asc" }, include: { events: true } } } });
  const snapshot = async (orderId: string) => JSON.stringify(await reload(orderId));
  const reconciliations = () => errorLog.filter(([name]) => name === "commerce.payment.reconciliation_required");

  async function visitReturn(userId: string | null, params: Record<string, string | string[] | undefined>) {
    try { await sessionUser.run(userId, () => returnPage.default({ searchParams: Promise.resolve(params) })); throw new Error("the return page must redirect"); }
    catch (error) {
      const match = /^NEXT_REDIRECT;[^;]*;([^;]+);/.exec((error as { digest?: string }).digest ?? "");
      if (!match) throw error;
      return match[1];
    }
  }


  let events: typeof import("../../lib/payments/events");
  before(async () => { events = await import("../../lib/payments/events"); });

  const reconciliationFor = (reason: string) => reconciliations().filter(([, details]) => (details as { reason?: string }).reason === reason);
  const statusOf = async (orderId: string) => (await reload(orderId)).payments.map((p) => p.status);
  /** Reports of the kind "something changed that Nexora did not apply": every one must be an error-level reconciliation entry. */
  const noTrustedRefundStates = (statuses: string[]) => assert.equal(statuses.some((s) => s === "REFUNDED" || s === "PARTIALLY_REFUNDED"), false, `statuses were ${statuses.join(",")}`);

  /** A paid order, plus the callback object Paymob would send for the refund of that same transaction. */
  async function paidOrder() {
    const placed = await placeOnline();
    const paid = transaction(placed.order, placed.payment!);
    assert.equal((await deliver(paid)).json.result, "processed");
    return { ...placed, paid, refundObj: (over: Record<string, unknown> = {}) => ({ ...paid, is_refunded: true, ...over }) };
  }

  /* ===================================================================== A. unsigned refund amount */
  describe("A. refunded_amount_cents is not signed, so it can never classify a refund", () => {
    it("one signature, three different refunded amounts: all yield the same outcome and none marks a refund", async () => {
      const { order, refundObj } = await paidOrder();
      const original = refundObj({ refunded_amount_cents: 2500 });
      const signature = sign(original);
      for (const amount of [2500, cents(order), 99_999_999, 0, null, "12500"]) assert.equal(sign(refundObj({ refunded_amount_cents: amount })), signature, "the HMAC is identical, so the amount is attacker-controlled");
      const flagged = reconciliationFor("refund_reported").length;
      assert.deepEqual((await deliver(original, { hmac: signature })).json, { accepted: true, result: "ignored" });
      assert.equal(reconciliationFor("refund_reported").length, flagged + 1);
      // The attacker changes ONLY the unsigned amount and replays under the same signature: same event, no new effect.
      for (const amount of [cents(order), 0, 99_999_999]) assert.deepEqual((await deliver(refundObj({ refunded_amount_cents: amount }), { hmac: signature })).json, { accepted: true, result: "duplicate" });
      const after = await reload(order.id);
      assert.deepEqual(after.payments.map((p) => p.status), ["PAID"], "the last verified state is retained");
      assert.equal(after.status, "CONFIRMED");
      assert.equal(after.payments[0].events.length, 2, "the paid event and one refund-report audit event");
      assert.equal(reconciliationFor("refund_reported").length, flagged + 1, "reported once, not once per replay");
    });

    it("a FULL-looking unsigned amount alone cannot make Nexora mark a full refund", async () => {
      const { order, refundObj } = await paidOrder();
      await deliver(refundObj({ refunded_amount_cents: cents(order) }));
      noTrustedRefundStates(await statusOf(order.id));
      assert.equal((await reload(order.id)).payments[0].status, "PAID");
    });

    it("a PARTIAL-looking unsigned amount alone cannot make Nexora mark a partial refund either", async () => {
      const { order, refundObj } = await paidOrder();
      await deliver(refundObj({ refunded_amount_cents: 100 }));
      noTrustedRefundStates(await statusOf(order.id));
    });

    it("the refund report is audit-recorded with identifiers only, and logs carry no amount, payload or card data", async () => {
      const before = errorLog.length;
      const { order, refundObj } = await paidOrder();
      await deliver(refundObj({ refunded_amount_cents: 77_777 }));
      const logged = JSON.stringify(errorLog.slice(before));
      assert.match(logged, /refund_reported/);
      for (const sensitive of ["77777", "2346", "MasterCard", HMAC_SECRET, "refunded_amount"]) assert.equal(logged.includes(sensitive), false, sensitive);
      const events = (await reload(order.id)).payments[0].events.map((event) => event.providerEventId);
      assert.ok(events.some((id) => /^transaction:\d+:REFUND_REPORTED$/.test(id)));
    });

    it("a refund report for a payment that was never paid changes nothing and is flagged", async () => {
      const { order, payment } = await placeOnline();
      const flagged = reconciliationFor("refund_reported").length;
      assert.deepEqual((await deliver(transaction(order, payment!, { is_refunded: true, refunded_amount_cents: cents(order) }))).json, { accepted: true, result: "ignored" });
      const after = await reload(order.id);
      assert.equal(after.payments[0].status, "PENDING");
      assert.equal(after.status, "PENDING");
      assert.equal(reconciliationFor("refund_reported").length, flagged + 1);
    });

    it("a stray refunded_amount_cents on an ordinary payment callback is ignored", async () => {
      const { order, payment } = await placeOnline();
      assert.equal((await deliver(transaction(order, payment!, { refunded_amount_cents: 12_500 }))).json.result, "processed");
      assert.equal((await reload(order.id)).payments[0].status, "PAID");
    });

    it("a refund report never restores stock, cancels the order or touches another payment", async () => {
      const { order, cart, refundObj } = await paidOrder();
      const stock = await stockOf(cart.variantId);
      await deliver(refundObj({ refunded_amount_cents: cents(order) }));
      assert.equal(await stockOf(cart.variantId), stock);
      assert.equal((await reload(order.id)).status, "CONFIRMED");
    });

    it("classification happens only when an adapter supplies an independently trusted status (the trust boundary is the adapter)", async () => {
      const { payment, order } = await paidOrder();
      const trusted = { provider: "PAYMOB" as const, eventType: "TRANSACTION", providerPaymentId: payment!.providerPaymentId!, amountCents: cents(order), currency: "EGP" };
      assert.equal(await events.processVerifiedPaymentEvent({ ...trusted, providerEventId: `trusted:${randomUUID()}`, status: "PARTIALLY_REFUNDED" }), "processed");
      assert.equal((await reload(order.id)).payments[0].status, "PARTIALLY_REFUNDED");
      assert.equal(await events.processVerifiedPaymentEvent({ ...trusted, providerEventId: `trusted:${randomUUID()}`, status: "REFUNDED" }), "processed");
      assert.equal((await reload(order.id)).payments[0].status, "REFUNDED");
      // ...and a trusted refund of a payment that was never collected is still refused.
      const unpaid = await placeOnline();
      assert.equal(await events.processVerifiedPaymentEvent({ ...trusted, providerPaymentId: unpaid.payment!.providerPaymentId!, amountCents: cents(unpaid.order), providerEventId: `trusted:${randomUUID()}`, status: "REFUNDED" }), "ignored");
      assert.equal((await reload(unpaid.order.id)).payments[0].status, "PENDING");
    });

    it("no Paymob callback, in any shape, can reach a refund status", async () => {
      const shapes: Array<Record<string, unknown>> = [{ is_refunded: true }, { is_refunded: true, refunded_amount_cents: 1 }, { is_refunded: true, refunded_amount_cents: 12500 }, { is_refunded: true, success: false }, { is_refunded: true, pending: true }, { is_refunded: true, is_voided: true }, { is_refunded: true, is_auth: true }, { is_refunded: true, error_occured: true, success: false }];
      for (const shape of shapes) {
        const { order, payment } = await placeOnline();
        await deliver(transaction(order, payment!));
        await deliver(transaction(order, payment!, shape));
        noTrustedRefundStates(await statusOf(order.id));
      }
    });
  });

  /* ===================================================================== B. unsigned merchant reference */
  describe("B. an unsigned merchant reference never selects a payment", () => {
    it("a valid signed callback whose merchant_order_id points at another customer's order updates only the signed payment", async () => {
      const mine = await placeOnline();
      const victim = await placeOnline();
      const real = transaction(mine.order, mine.payment!);
      const forged = { ...real, order: { ...real.order, merchant_order_id: victim.order.orderNumber } };
      assert.equal(sign(forged), sign(real), "the swap of the unsigned reference does not disturb the HMAC");
      assert.equal((await deliver(forged, { hmac: sign(real) })).json.result, "processed");
      assert.deepEqual(await statusOf(mine.order.id), ["PAID"], "the payment named by the signed order id is the one updated");
      const untouched = await reload(victim.order.id);
      assert.equal(untouched.status, "PENDING");
      assert.deepEqual(untouched.payments.map((p) => p.status), ["PENDING"]);
      assert.equal(untouched.payments[0].events.length, 0);
    });

    it("the same swap on special_reference and extras is equally powerless", async () => {
      const mine = await placeOnline();
      const victim = await placeOnline();
      const real = transaction(mine.order, mine.payment!);
      const forged = { ...real, special_reference: victim.order.orderNumber, extras: { nexora_order_number: victim.order.orderNumber } };
      await deliver(forged, { hmac: sign(real) });
      assert.deepEqual(await statusOf(victim.order.id), ["PENDING"]);
      assert.deepEqual(await statusOf(mine.order.id), ["PAID"]);
    });

    it("a signed callback whose Paymob order id is unknown cannot be attached to a payment through the reference, even one with no provider id", async () => {
      const victim = await placeOnline();
      // The shape the old fallback matched: an attempt that never stored its provider id.
      await prisma.payment.update({ where: { id: victim.payment!.id }, data: { providerPaymentId: null, checkoutUrl: null } });
      const strangerOrder = await placeOnline();
      const before = await snapshot(victim.order.id);
      const flagged = reconciliationFor("unknown_payment").length;
      const unknownPaymobOrder = Number(`88${Date.now() % 1_000_000}${++counter}`);
      const callback = transaction({ orderNumber: victim.order.orderNumber, totalPrice: victim.order.totalPrice }, { providerPaymentId: String(unknownPaymobOrder) });
      assert.deepEqual((await deliver(callback)).json, { accepted: true, result: "ignored" });
      assert.equal(await snapshot(victim.order.id), before, "the victim's order and payment are untouched");
      assert.equal(reconciliationFor("unknown_payment").length, flagged + 1, "reported for reconciliation");
      assert.equal((await reload(strangerOrder.order.id)).payments[0].status, "PENDING");
      const logged = JSON.stringify(reconciliationFor("unknown_payment").at(-1));
      assert.equal(logged.includes(victim.order.orderNumber), false, "the untrusted reference is not even logged");
    });

    it("a callback with a garbage, empty or missing reference is processed normally", async () => {
      for (const reference of [null, "", "NX-NOT-A-REF", "'; DROP TABLE \"Payment\"; --"]) {
        const { order, payment } = await placeOnline();
        const real = transaction(order, payment!);
        const sent = { ...real, order: { ...real.order, merchant_order_id: reference } };
        assert.equal((await deliver(sent, { hmac: sign(real) })).json.result, "processed", String(reference));
        assert.deepEqual(await statusOf(order.id), ["PAID"]);
      }
    });

    it("a callback correlated by the signed order id behaves exactly as before (success, duplicate)", async () => {
      const { order, payment } = await placeOnline();
      const obj = transaction(order, payment!);
      assert.equal((await deliver(obj)).json.result, "processed");
      assert.equal((await deliver(obj)).json.result, "duplicate");
      assert.equal((await reload(order.id)).status, "CONFIRMED");
    });

    it("the processor itself has no way to correlate by reference: an event carrying one is matched on the provider id only", async () => {
      const victim = await placeOnline();
      await prisma.payment.update({ where: { id: victim.payment!.id }, data: { providerPaymentId: null } });
      const result = await events.processVerifiedPaymentEvent({ provider: "PAYMOB", eventType: "TRANSACTION", providerEventId: `x:${randomUUID()}`, providerPaymentId: "999000111222", amountCents: cents(victim.order), currency: "EGP", status: "PAID", orderReference: victim.order.orderNumber } as never);
      assert.equal(result, "ignored");
      assert.deepEqual(await statusOf(victim.order.id), ["PENDING"]);
    });

    it("the customer of a payment can never be changed by callback content: a paid callback confirms only its own order", async () => {
      const a = await placeOnline();
      const b = await placeOnline();
      const real = transaction(a.order, a.payment!);
      await deliver({ ...real, order: { ...real.order, merchant_order_id: b.order.orderNumber } }, { hmac: sign(real) });
      assert.equal((await reload(a.order.id)).status, "CONFIRMED");
      assert.equal((await reload(b.order.id)).status, "PENDING");
      assert.equal(await prisma.order.count({ where: { userId: a.userId } }), 1);
    });
  });

  /* ===================================================================== C. integration id */
  describe("C. the signed integration id must match the configured one", () => {
    it("a matching integration id is processed", async () => {
      const { order, payment } = await placeOnline();
      assert.equal((await deliver(transaction(order, payment!, { integration_id: 424242 }))).json.result, "processed");
      const second = await placeOnline();
      assert.equal((await deliver(transaction(second.order, second.payment!, { integration_id: "424242" }))).json.result, "processed");
    });

    it("a validly signed callback for a different integration changes nothing, answers safely and is flagged with identifiers only", async () => {
      const { order, payment } = await placeOnline();
      const before = await snapshot(order.id);
      const flagged = reconciliationFor("integration_mismatch").length;
      const response = await deliver(transaction(order, payment!, { integration_id: 111111 }));
      assert.deepEqual(response, { status: 200, json: { accepted: true, result: "ignored" } });
      assert.equal(await snapshot(order.id), before);
      const entries = reconciliationFor("integration_mismatch");
      assert.equal(entries.length, flagged + 1);
      const details = entries.at(-1)![1] as Record<string, unknown>;
      assert.deepEqual(Object.keys(details).sort(), ["expectedIntegrationId", "providerPaymentId", "reason", "receivedIntegrationId", "transactionId"].sort().concat(["provider"]).sort());
      assert.equal(details.receivedIntegrationId, "111111");
      assert.equal(details.expectedIntegrationId, "424242");
      const logged = JSON.stringify(entries.at(-1));
      for (const sensitive of ["2346", "MasterCard", HMAC_SECRET, "sk_test_phase5_secret"]) assert.equal(logged.includes(sensitive), false, sensitive);
    });

    it("a mismatching integration id on a FAILED or REFUND callback is equally ignored", async () => {
      const { order, payment } = await placeOnline();
      await deliver(transaction(order, payment!, { integration_id: 111111, success: false, error_occured: true }));
      assert.deepEqual(await statusOf(order.id), ["PENDING"]);
      await deliver(transaction(order, payment!));
      await deliver(transaction(order, payment!, { integration_id: 111111, is_refunded: true }));
      assert.deepEqual(await statusOf(order.id), ["PAID"]);
    });

    it("tampering with integration_id after signing is rejected as a bad signature (400), not acknowledged", async () => {
      const { order, payment } = await placeOnline();
      const real = transaction(order, payment!);
      assert.equal((await deliver({ ...real, integration_id: 111111 }, { hmac: sign(real) })).status, 400);
      assert.deepEqual(await statusOf(order.id), ["PENDING"]);
    });

    it("an unsigned foreign-integration callback is a 400, never a 200", async () => {
      const { order, payment } = await placeOnline();
      assert.equal((await deliver(transaction(order, payment!, { integration_id: 111111 }), { hmac: "0".repeat(128) })).status, 400);
      assert.equal((await deliver(transaction(order, payment!, { integration_id: 111111 }), { hmac: null })).status, 400);
    });

    it("a missing integration id never applies", async () => {
      const { order, payment } = await placeOnline();
      const { integration_id: _omitted, ...rest } = transaction(order, payment!);
      void _omitted;
      const response = await deliver(rest);
      assert.notEqual(response.json.result, "processed");
      assert.deepEqual(await statusOf(order.id), ["PENDING"]);
    });
  });

  /* ===================================================================== D. child transactions */
  describe("D. child transactions are not applied, and are reported for reconciliation", () => {
    it("an authenticated refund/void/capture child is acknowledged, changes nothing and is flagged with identifiers only", async () => {
      const { order, payment } = await placeOnline();
      await deliver(transaction(order, payment!));
      const before = await snapshot(order.id);
      const flagged = reconciliationFor("child_transaction").length;
      for (const flags of [{ has_parent_transaction: true }, { has_parent_transaction: true, is_refunded: true, refunded_amount_cents: 12_500 }, { has_parent_transaction: true, is_voided: true }, { has_parent_transaction: true, success: false }]) {
        assert.deepEqual((await deliver(transaction(order, payment!, flags))).json, { accepted: true, result: "ignored" });
      }
      assert.equal(await snapshot(order.id), before);
      assert.equal(reconciliationFor("child_transaction").length, flagged + 4);
      const logged = JSON.stringify(reconciliationFor("child_transaction").slice(-4));
      for (const sensitive of ["12500", "2346", "MasterCard", HMAC_SECRET]) assert.equal(logged.includes(sensitive), false, sensitive);
      assert.match(logged, /providerPaymentId/);
      assert.match(logged, /transactionId/);
    });

    it("an unauthenticated child is rejected and not logged as a reconciliation item", async () => {
      const { order, payment } = await placeOnline();
      const flagged = reconciliationFor("child_transaction").length;
      assert.equal((await deliver(transaction(order, payment!, { has_parent_transaction: true }), { hmac: "0".repeat(128) })).status, 400);
      assert.equal(reconciliationFor("child_transaction").length, flagged);
    });
  });

  /* ===================================================================== E. no-reference return */
  describe("E. a return without a reference never guesses an order", () => {
    it("redirects to the order list when no reference is present, even if the customer has online orders", async () => {
      const { userId } = await placeOnline();
      assert.equal(await visitReturn(userId, {}), "/account/orders");
      assert.equal(await visitReturn(userId, { success: "true", pending: "false", id: "1" }), "/account/orders");
    });

    it("still resolves a real Paymob reference, and still refuses someone else's", async () => {
      const owner = await placeOnline();
      assert.equal(await visitReturn(owner.userId, { order: owner.payment!.providerPaymentId! }), `/order/${owner.order.id}`);
      const other = await makeUser("not-owner");
      assert.equal(await visitReturn(other, { order: owner.payment!.providerPaymentId! }), "/account/orders");
    });
  });

  /* ===================================================================== F. cancelled payment on a pending order */
  describe("F. a cancelled payment on a pending order", () => {
    it("is reached by an authenticated void of an unpaid attempt, leaves the order pending, and offers no retry", async () => {
      const { order, payment } = await placeOnline();
      assert.equal((await deliver(transaction(order, payment!, { is_voided: true }))).json.result, "processed");
      const state = await reload(order.id);
      assert.equal(state.status, "PENDING");
      assert.equal(state.payments[0].status, "CANCELLED");
      const shown = view.onlinePaymentView(state, state.payments[0]);
      assert.equal(shown.action, "none", "a merchant-side cancellation is not self-service retryable");
      assert.equal(shown.awaitingConfirmation, false);
      assert.equal(shown.paymentCancelled, true);
    });

    it("a void of a collected payment is never applied silently: it is flagged", async () => {
      const { order, payment } = await placeOnline();
      await deliver(transaction(order, payment!));
      const flagged = reconciliations().length;
      assert.equal((await deliver(transaction(order, payment!, { is_voided: true }))).json.result, "ignored");
      assert.deepEqual(await statusOf(order.id), ["PAID"]);
      assert.equal(reconciliations().length, flagged + 1);
    });

    it("the retry action itself refuses a cancelled payment: a hand-crafted request starts no attempt, makes no provider call, and lands on the order", async () => {
      const { order, payment, userId } = await placeOnline();
      await deliver(transaction(order, payment!, { is_voided: true }));
      const calls = paymobCalls.length;
      const form = new FormData(); form.set("orderId", order.id); form.set("idempotencyKey", randomUUID());
      const target = await sessionUser.run(userId, async () => { try { await orderActions.retryPaymobPaymentAction(form); return "returned"; } catch (error) { return /^NEXT_REDIRECT;[^;]*;([^;]+);/.exec((error as { digest?: string }).digest ?? "")?.[1] ?? "other"; } });
      assert.equal(target, `/order/${order.id}`);
      assert.equal(paymobCalls.length, calls, "no Paymob call");
      const after = await reload(order.id);
      assert.deepEqual(after.payments.map((p) => p.status), ["CANCELLED"], "no new attempt row");
      assert.equal(after.status, "PENDING");
    });

    it("the same refusal applies even when a later attempt exists, and to a replayed key; other states still retry normally", async () => {
      const { order, payment, userId } = await placeOnline();
      await deliver(transaction(order, payment!, { success: false, error_occured: true }));
      const key = randomUUID();
      const form = new FormData(); form.set("orderId", order.id); form.set("idempotencyKey", key);
      const run = (f: FormData) => sessionUser.run(userId, async () => { try { await orderActions.retryPaymobPaymentAction(f); return "returned"; } catch (error) { return /^NEXT_REDIRECT;[^;]*;([^;]+);/.exec((error as { digest?: string }).digest ?? "")?.[1] ?? "other"; } });
      assert.match((await run(form)) ?? "", /unifiedcheckout/, "a FAILED attempt still retries");
      const second = (await reload(order.id)).payments[1];
      await deliver(transaction(order, second, { is_voided: true }));
      assert.equal(await run(form), `/order/${order.id}`, "replaying the earlier key after a cancellation is refused too");
      const fresh = new FormData(); fresh.set("orderId", order.id); fresh.set("idempotencyKey", randomUUID());
      assert.equal(await run(fresh), `/order/${order.id}`);
      assert.deepEqual((await reload(order.id)).payments.map((p) => p.status), ["FAILED", "CANCELLED"]);
    });

    it("a FAILED attempt remains the only attempt state that offers Retry", async () => {
      const failed = await placeOnline();
      await deliver(transaction(failed.order, failed.payment!, { success: false, error_occured: true }));
      const state = await reload(failed.order.id);
      assert.equal(view.onlinePaymentView(state, state.payments[0]).action, "retry");
      assert.equal(view.onlinePaymentView(state, state.payments[0]).paymentCancelled, undefined);
    });
  });
});
