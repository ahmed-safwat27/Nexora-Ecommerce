// Phase 5: Paymob order/payment consistency, webhook security and the hosted-checkout return flow, end to end.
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

describe("Phase 5 Paymob consistency, webhook and return flow (real database)", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, () => {
  let prisma: PrismaClientT;
  let pool: { end(): Promise<void> };
  let orderActions: OrderActions;
  let utils: Utils;
  let route: typeof import("../../app/api/payments/paymob/webhook/route");
  let returnPage: typeof import("../../app/(root)/payment/paymob/return/page");
  let returnOrder: typeof import("../../lib/payments/return-order");
  let view: typeof import("../../lib/payments/online-payment-action");
  let money: typeof import("../../lib/commerce/money");

  const suffix = randomUUID().slice(0, 8);
  let counter = 0;
  let txn = 700_000;
  const created = { users: [] as string[], products: [] as string[], variants: [] as string[], categories: [] as string[] };

  // ---- the simulated Paymob endpoint ---------------------------------------------------------------
  type PaymobCall = { url: string; body: string };
  const paymobCalls: PaymobCall[] = [];
  let paymobMode: "ok" | "fail" | "throw" = "ok";
  const fakeFetch: typeof fetch = async (input, init) => {
    paymobCalls.push({ url: String(input), body: typeof init?.body === "string" ? init.body : "" });
    if (paymobMode === "throw") throw new TypeError("fetch failed");
    if (paymobMode === "fail") return new Response("provider down", { status: 503 });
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
    const [{ Pool }, { PrismaPg }, { PrismaClient }, orderModule, utilsModule, routeModule, pageModule, returnModule, viewModule, moneyModule] = await Promise.all([
      import("pg"), import("@prisma/adapter-pg"), import("../../lib/generated/prisma/client"),
      import("../../lib/actions/order.actions"), import("../../lib/payments/providers/paymob-utils"),
      import("../../app/api/payments/paymob/webhook/route"), import("../../app/(root)/payment/paymob/return/page"),
      import("../../lib/payments/return-order"), import("../../lib/payments/online-payment-action"), import("../../lib/commerce/money"),
    ]);
    const p = new Pool({ connectionString: databaseUrl, max: 12 });
    pool = p;
    prisma = new PrismaClient({ adapter: new PrismaPg(p) });
    orderActions = orderModule; utils = utilsModule; route = routeModule; returnPage = pageModule; returnOrder = returnModule; view = viewModule; money = moneyModule;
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

  /* ===================================================================== 1. order + attempt creation */
  describe("1. order and payment attempt creation", () => {
    it("commits the order, the stock deduction and the attempt, then makes exactly one provider call from server-side data", async () => {
      const calls = paymobCalls.length;
      const { order, payment, placed, cart } = await placeOnline({ deliveryNotes: "Gate code 4711 leave with the doorman" });
      assert.equal(order.status, "PENDING");
      assert.equal(order.paymentMethod, "ONLINE");
      assert.equal(order.payments.length, 1);
      assert.equal(payment!.status, "PENDING");
      assert.ok(payment!.providerPaymentId && payment!.checkoutUrl && payment!.initiationStartedAt);
      assert.equal(await stockOf(cart.variantId), 4, "stock deducted exactly once");
      assert.equal(paymobCalls.length, calls + 1);
      assert.match(placed.redirectTo!, /^https:\/\/accept\.paymob\.test\/unifiedcheckout\/\?publicKey=pk_test_phase5&clientSecret=cs_/);
      assert.equal(placed.redirectTo, payment!.checkoutUrl);

      const body = JSON.parse(paymobCalls.at(-1)!.body);
      assert.equal(body.amount, cents(order));
      assert.equal(Number(payment!.amount), Number(order.totalPrice), "the payment amount is the committed order total");
      assert.equal(body.special_reference, order.orderNumber);
      assert.equal(body.billing_data.country, "EG", "the Arabic country spelling is mapped for Paymob");
      assert.equal(((order.shippingAddress as { country: string }).country), "مصر", "the order snapshot keeps what the customer entered");
      assert.equal(body.items.length, 1);
      assert.equal(body.items[0].amount, body.amount);
      assert.equal(paymobCalls.at(-1)!.body.includes("4711"), false, "delivery notes are never sent to Paymob");
      assert.equal(paymobCalls.at(-1)!.body.includes("doorman"), false);
      assert.equal(paymobCalls.at(-1)!.body.includes("sk_test_phase5_secret"), false);
      assert.equal(paymobCalls.at(-1)!.url, "https://accept.paymob.test/v1/intention/");
    });

    it("never takes an amount, discount, shipping fee or currency from the client", async () => {
      const { order } = await placeOnline({ amount: "1", totalPrice: "1.00", shippingPrice: "0", discountPrice: "99", currency: "USD", amount_cents: "100" });
      const body = JSON.parse(paymobCalls.at(-1)!.body);
      assert.equal(body.amount, cents(order));
      assert.notEqual(body.amount, 100);
      assert.equal(body.currency, "EGP");
      assert.ok(Number(order.totalPrice) >= 100);
    });

    it("a repeated checkout submission with the same key creates no second order, attempt, provider call or stock deduction", async () => {
      const first = await placeOnline();
      const calls = paymobCalls.length;
      const again = await submit(first.userId, { checkoutKey: first.checkoutKey });
      assert.equal(again.redirectTo, first.payment!.checkoutUrl);
      assert.equal(await prisma.order.count({ where: { userId: first.userId } }), 1);
      assert.equal((await reload(first.order.id)).payments.length, 1);
      assert.equal(paymobCalls.length, calls, "the stored hosted checkout is reused");
      assert.equal(await stockOf(first.cart.variantId), 4);
    });

    it("COD behavior is unchanged: no Paymob call, no hosted checkout, order is confirmed for cash", async () => {
      const userId = await makeUser("cod");
      const cart = await cartFor(userId);
      const calls = paymobCalls.length;
      const result = await submit(userId, { paymentMethod: "COD" });
      assert.match(result.redirectTo!, /^\/order\/[0-9a-f-]{36}$/);
      assert.equal(paymobCalls.length, calls);
      const order = await prisma.order.findFirstOrThrow({ where: { userId }, include: { payments: true } });
      assert.equal(order.paymentMethod, "COD");
      assert.equal(order.status, "CONFIRMED", "unchanged Phase 4F behavior: a cash order is confirmed at checkout");
      assert.equal(order.payments.every((payment) => payment.provider !== "PAYMOB" && !payment.checkoutUrl), true);
      assert.equal(await stockOf(cart.variantId), 4);
    });
  });

  /* ===================================================================== 2. webhook: success + idempotency */
  describe("2. authenticated success and idempotent processing", () => {
    it("an authenticated PAID callback confirms the order and records the payment exactly once", async () => {
      const { order, payment } = await placeOnline();
      const result = await deliver(transaction(order, payment!));
      assert.deepEqual(result, { status: 200, json: { accepted: true, result: "processed" } });
      const after = await reload(order.id);
      assert.equal(after.status, "CONFIRMED");
      assert.equal(after.payments[0].status, "PAID");
      assert.ok(after.payments[0].paidAt);
      assert.equal(after.payments[0].failureReason, null);
      assert.equal(after.payments[0].events.length, 1);
      assert.match(after.payments[0].events[0].providerEventId, /^transaction:\d+:PAID$/);
    });

    it("a duplicate delivery of the same callback changes nothing", async () => {
      const { order, payment } = await placeOnline();
      const obj = transaction(order, payment!);
      assert.equal((await deliver(obj)).json.result, "processed");
      const before = await snapshot(order.id);
      for (let i = 0; i < 3; i++) assert.deepEqual((await deliver(obj)).json, { accepted: true, result: "duplicate" });
      assert.equal(await snapshot(order.id), before, "paidAt, status and events are untouched");
    });

    it("two identical callbacks delivered at the same instant are processed once", async () => {
      const { order, payment } = await placeOnline();
      const obj = transaction(order, payment!);
      const results = await Promise.all([deliver(obj), deliver(obj), deliver(obj)]);
      assert.deepEqual(results.map((r) => r.status), [200, 200, 200]);
      assert.equal(results.filter((r) => r.json.result === "processed").length, 1);
      assert.equal((await reload(order.id)).payments[0].events.length, 1);
    });

    it("does NOT correlate through the unsigned order reference: an attempt that never stored its provider id is left alone and the callback is flagged (Phase 5.1)", async () => {
      const userId = await makeUser("fallback");
      const { order } = await placeOnline({}, userId);
      // An attempt whose provider response was lost: the claim exists but no provider id was saved.
      const orphan = await prisma.payment.create({ data: { orderId: order.id, provider: "PAYMOB", method: "ONLINE", status: "PENDING", amount: order.totalPrice, currency: "EGP", idempotencyKey: randomUUID(), initiationStartedAt: new Date() } });
      await prisma.payment.update({ where: { id: order.payments[0].id }, data: { status: "CANCELLED" } });
      const before = await snapshot(order.id);
      const providerOrderId = Number(`77${Date.now() % 1000000}${++counter}`);
      const result = await deliver(transaction(order, { providerPaymentId: String(providerOrderId) }));
      assert.equal(result.json.result, "ignored");
      const stored = await prisma.payment.findUniqueOrThrow({ where: { id: orphan.id } });
      assert.equal(stored.status, "PENDING");
      assert.equal(stored.providerPaymentId, null);
      assert.equal(await snapshot(order.id), before);
      assert.equal(reconciliations().at(-1) && (reconciliations().at(-1)![1] as { reason: string }).reason, "unknown_payment");
    });

    it("a callback for an unknown payment is acknowledged, changes nothing and is logged without its payload", async () => {
      const { order, payment } = await placeOnline();
      const before = await snapshot(order.id);
      const infoBefore = infoLog.length;
      const stranger = transaction({ orderNumber: "NX-000000000000", totalPrice: order.totalPrice }, { providerPaymentId: "424242424242" });
      assert.deepEqual((await deliver(stranger)).json, { accepted: true, result: "ignored" });
      assert.equal(await snapshot(order.id), before);
      assert.ok(payment);
      const logged = JSON.stringify(reconciliations().concat(infoLog.slice(infoBefore) as never));
      assert.equal(logged.includes("2346"), false, "no card digits");
      assert.equal(logged.includes("MasterCard"), false);
      assert.equal(logged.includes(HMAC_SECRET), false);
    });
  });

  /* ===================================================================== 3. webhook: rejection before any state change */
  describe("3. forged, modified, malformed and oversized callbacks never reach an order or payment", () => {
    async function expectUntouched(label: string, send: (order: Awaited<ReturnType<typeof placeOnline>>["order"], payment: NonNullable<Awaited<ReturnType<typeof placeOnline>>["payment"]>) => Promise<{ status: number }>, status: number) {
      const { order, payment } = await placeOnline();
      const before = await snapshot(order.id);
      const result = await send(order, payment!);
      assert.equal(result.status, status, label);
      assert.equal(await snapshot(order.id), before, `${label}: order, payment and events unchanged`);
      assert.equal((await reload(order.id)).status, "PENDING", label);
    }

    it("missing signature -> 400", () => expectUntouched("missing hmac", (o, p) => deliver(transaction(o, p), { hmac: null }), 400));
    it("invalid signature -> 400", () => expectUntouched("invalid hmac", (o, p) => deliver(transaction(o, p), { hmac: "0".repeat(128) }), 400));
    it("malformed signature -> 400", () => expectUntouched("malformed hmac", (o, p) => deliver(transaction(o, p), { hmac: "not-hex" }), 400));
    it("signature computed with the wrong secret -> 400", () => expectUntouched("wrong secret", (o, p) => { const obj = transaction(o, p); return deliver(obj, { hmac: createHmac("sha512", "other").update(utils.canonicalPaymobHmac(obj)).digest("hex") }); }, 400));
    it("a body modified after signing (amount) -> 400", () => expectUntouched("modified amount", (o, p) => { const obj = transaction(o, p); const signature = sign(obj); return deliver({ ...obj, amount_cents: 1 }, { hmac: signature }); }, 400));
    it("a body modified after signing (failed -> success) -> 400", () => expectUntouched("modified success", (o, p) => { const obj = transaction(o, p, { success: false, error_occured: true }); const signature = sign(obj); return deliver({ ...obj, success: true, error_occured: false }, { hmac: signature }); }, 400));
    it("a body modified after signing (another order's id) -> 400", () => expectUntouched("modified order", (o, p) => { const obj = transaction(o, p); const signature = sign(obj); return deliver({ ...obj, order: { ...obj.order, id: obj.order.id + 1 } }, { hmac: signature }); }, 400));
    it("a signature in the x-paymob-hmac header is accepted only when valid", () => expectUntouched("bad header hmac", (o, p) => deliver(transaction(o, p), { hmac: null, headers: { "x-paymob-hmac": "1".repeat(128) } }), 400));
    it("malformed JSON -> 400", () => expectUntouched("malformed json", () => deliver({}, { raw: "{ not json", hmac: "x" }), 400));
    it("an empty body -> 400", () => expectUntouched("empty body", () => deliver({}, { raw: "", hmac: "x" }), 400));
    it("a signed payload that violates the transaction contract -> 400", () => expectUntouched("bad contract", (o, p) => { const obj = { ...transaction(o, p), source_data: undefined }; return deliver(obj); }, 400));
    it("a wrong or missing Content-Type -> 415", async () => {
      await expectUntouched("text/plain", (o, p) => deliver(transaction(o, p), { contentType: "text/plain" }), 415);
      await expectUntouched("no content-type", (o, p) => deliver(transaction(o, p), { contentType: null }), 415);
    });
    it("a Content-Type with a charset is accepted", async () => {
      const { order, payment } = await placeOnline();
      assert.equal((await deliver(transaction(order, payment!), { contentType: "Application/JSON; charset=utf-8" })).status, 200);
    });
    it("an oversized body is rejected by declared length -> 413", () => expectUntouched("declared size", (o, p) => deliver(transaction(o, p), { headers: { "content-length": "262145" } }), 413));
    it("an oversized body is rejected while streaming, without a Content-Length -> 413", () => expectUntouched("streamed size", async () => {
      const chunk = new Uint8Array(65_536).fill(97);
      let sent = 0;
      const stream = new ReadableStream<Uint8Array>({ pull(controller) { if (sent++ < 6) controller.enqueue(chunk); else controller.close(); } });
      const request = new Request("https://shop.test/api/payments/paymob/webhook?hmac=x", { method: "POST", headers: { "content-type": "application/json" }, body: stream, duplex: "half" } as RequestInit);
      assert.equal(request.headers.get("content-length"), null);
      return { status: (await route.POST(request)).status };
    }, 413));
    it("a body exactly at the limit is read, then rejected as unauthenticated rather than as too large", async () => {
      const filler = "a".repeat(262_144 - JSON.stringify({ x: "" }).length);
      assert.equal((await deliver({}, { raw: JSON.stringify({ x: filler }), hmac: "x" })).status, 400);
    });
    it("a GET is not an accepted way to deliver a callback", () => { assert.equal("GET" in route, false); assert.equal("PUT" in route, false); });
  });

  /* ===================================================================== 4. failures, retries, multiple attempts */
  describe("4. failed payments, retries and multiple attempts on one order", () => {
    it("a signed failure leaves the order payable and the stock reserved", async () => {
      const { order, payment, cart } = await placeOnline();
      assert.equal((await deliver(transaction(order, payment!, { success: false, error_occured: true }))).json.result, "processed");
      const after = await reload(order.id);
      assert.equal(after.status, "PENDING");
      assert.equal(after.payments[0].status, "FAILED");
      assert.equal(await stockOf(cart.variantId), 4);
      assert.equal(view.onlinePaymentView(after, after.payments[0]).action, "retry");
    });

    it("retry on the same order creates one new attempt: no new order, no second stock deduction, correct amount", async () => {
      const { order, payment, cart, userId } = await placeOnline();
      await deliver(transaction(order, payment!, { success: false, error_occured: true }));
      const calls = paymobCalls.length;
      const key = randomUUID();
      const form = new FormData(); form.set("orderId", order.id); form.set("idempotencyKey", key);
      const target = await sessionUser.run(userId, async () => { try { await orderActions.retryPaymobPaymentAction(form); } catch (error) { return /^NEXT_REDIRECT;[^;]*;([^;]+);/.exec((error as { digest?: string }).digest ?? "")![1]; } });
      assert.match(target!, /^https:\/\/accept\.paymob\.test\/unifiedcheckout\//);
      const after = await reload(order.id);
      assert.equal(after.payments.length, 2);
      assert.equal(after.payments[1].status, "PENDING");
      assert.equal(after.payments[1].idempotencyKey, key);
      assert.notEqual(after.payments[0].providerPaymentId, after.payments[1].providerPaymentId);
      assert.equal(paymobCalls.length, calls + 1);
      assert.equal(JSON.parse(paymobCalls.at(-1)!.body).amount, cents(order));
      assert.equal(await prisma.order.count({ where: { userId } }), 1);
      assert.equal(await stockOf(cart.variantId), 4);

      // Repeating the same retry (a refresh or double click) reuses the stored checkout: no extra attempt or provider call.
      const again = await sessionUser.run(userId, async () => { try { await orderActions.retryPaymobPaymentAction(form); } catch (error) { return /^NEXT_REDIRECT;[^;]*;([^;]+);/.exec((error as { digest?: string }).digest ?? "")![1]; } });
      assert.equal(again, target);
      assert.equal((await reload(order.id)).payments.length, 2);
      assert.equal(paymobCalls.length, calls + 1);
    });

    it("the second attempt's callback is correlated to the second attempt only", async () => {
      const { order, payment, userId } = await placeOnline();
      await deliver(transaction(order, payment!, { success: false, error_occured: true }));
      const form = new FormData(); form.set("orderId", order.id); form.set("idempotencyKey", randomUUID());
      await sessionUser.run(userId, async () => { try { await orderActions.retryPaymobPaymentAction(form); } catch { /* redirect */ } });
      const [first, second] = (await reload(order.id)).payments;
      assert.equal((await deliver(transaction(order, second))).json.result, "processed");
      const after = await reload(order.id);
      assert.equal(after.status, "CONFIRMED");
      assert.deepEqual(after.payments.map((p) => p.status), ["FAILED", "PAID"]);
      assert.equal(after.payments.filter((p) => p.status === "PAID").length, 1);
      assert.equal(first.id, after.payments[0].id);
    });

    it("a late success on a failed attempt, when nothing else was collected, confirms the order", async () => {
      const { order, payment } = await placeOnline();
      await deliver(transaction(order, payment!, { success: false, error_occured: true }));
      assert.equal((await deliver(transaction(order, payment!))).json.result, "processed");
      const after = await reload(order.id);
      assert.equal(after.status, "CONFIRMED");
      assert.equal(after.payments[0].status, "PAID");
    });

    it("a late success on a failed attempt AFTER another attempt was paid is never applied, and is loudly flagged for refund", async () => {
      const { order, payment, userId } = await placeOnline();
      await deliver(transaction(order, payment!, { success: false, error_occured: true }));
      const form = new FormData(); form.set("orderId", order.id); form.set("idempotencyKey", randomUUID());
      await sessionUser.run(userId, async () => { try { await orderActions.retryPaymobPaymentAction(form); } catch { /* redirect */ } });
      const [first, second] = (await reload(order.id)).payments;
      await deliver(transaction(order, second));
      const flagged = reconciliations().length;
      const late = transaction(order, first);
      assert.deepEqual((await deliver(late)).json, { accepted: true, result: "ignored" });
      const after = await reload(order.id);
      assert.deepEqual(after.payments.map((p) => p.status), ["FAILED", "PAID"], "the first attempt stays failed");
      assert.equal(after.payments.filter((p) => p.status === "PAID").length, 1, "exactly one collection is recorded");
      assert.equal(reconciliations().length, flagged + 1);
      assert.equal((reconciliations().at(-1)![1] as { reason: string }).reason, "already_collected");
      assert.equal(after.payments[0].events.length, 2, "the unapplied collection stays traceable (its failure and its late success)");
    });

    it("two successful callbacks racing for two attempts on one order collect exactly once", async () => {
      const { order, payment, userId } = await placeOnline();
      await deliver(transaction(order, payment!, { success: false, error_occured: true }));
      const form = new FormData(); form.set("orderId", order.id); form.set("idempotencyKey", randomUUID());
      await sessionUser.run(userId, async () => { try { await orderActions.retryPaymobPaymentAction(form); } catch { /* redirect */ } });
      const [first, second] = (await reload(order.id)).payments;
      const results = await Promise.all([deliver(transaction(order, first)), deliver(transaction(order, second))]);
      assert.deepEqual(results.map((r) => r.status), [200, 200]);
      const after = await reload(order.id);
      assert.equal(after.payments.filter((p) => p.status === "PAID").length, 1, "the database guard allows one collection");
      assert.equal(after.status, "CONFIRMED");
      assert.equal(results.filter((r) => r.json.result === "processed").length, 1);
    });

    it("a conflicting failure after a success never un-pays the order", async () => {
      const { order, payment } = await placeOnline();
      await deliver(transaction(order, payment!));
      const before = await snapshot(order.id);
      assert.equal((await deliver(transaction(order, payment!, { success: false, error_occured: true }))).json.result, "ignored");
      assert.equal(await snapshot(order.id), before);
      assert.equal((await reload(order.id)).payments[0].status, "PAID");
    });

    it("a second, different successful transaction on a paid payment is recorded for audit but cannot rewrite paidAt", async () => {
      const { order, payment } = await placeOnline();
      await deliver(transaction(order, payment!));
      const paidAt = (await reload(order.id)).payments[0].paidAt!.toISOString();
      const flagged = reconciliations().length;
      assert.equal((await deliver(transaction(order, payment!))).json.result, "ignored");
      const after = await reload(order.id);
      assert.equal(after.payments[0].paidAt!.toISOString(), paidAt);
      assert.equal(after.payments[0].events.length, 2, "the second transaction is on record");
      assert.equal(reconciliations().length, flagged + 1);
      assert.equal((reconciliations().at(-1)![1] as { reason: string }).reason, "second_collection");
    });
  });

  /* ===================================================================== 5. amount, currency, cancellation */
  describe("5. the server-persisted amount and the order's lifecycle are authoritative", () => {
    it("a signed PAID callback for a different amount is not applied, and is flagged", async () => {
      const { order, payment } = await placeOnline();
      const flagged = reconciliations().length;
      for (const amount of [cents(order) - 1, cents(order) + 1, 100, 0]) {
        assert.equal((await deliver(transaction(order, payment!, { amount_cents: amount }))).json.result, "ignored");
      }
      const after = await reload(order.id);
      assert.equal(after.status, "PENDING");
      assert.equal(after.payments[0].status, "PENDING");
      assert.equal(after.payments[0].paidAt, null);
      assert.equal(reconciliations().length, flagged + 4);
      assert.equal((reconciliations().at(-1)![1] as { reason: string }).reason, "amount_mismatch");
      // The genuine callback still works afterwards: the rejection recorded nothing that blocks it.
      assert.equal((await deliver(transaction(order, payment!))).json.result, "processed");
    });

    it("a signed PAID callback in another currency is not applied", async () => {
      const { order, payment } = await placeOnline();
      assert.equal((await deliver(transaction(order, payment!, { currency: "USD" }))).json.result, "ignored");
      assert.equal((await reload(order.id)).payments[0].status, "PENDING");
      assert.equal((reconciliations().at(-1)![1] as { reason: string }).reason, "currency_mismatch");
      assert.equal((await deliver(transaction(order, payment!, { currency: "egp" }))).json.result, "processed", "currency case is not significant");
    });

    it("a payment collected after the order was cancelled is not applied and is flagged for refund", async () => {
      const { order, payment } = await placeOnline();
      await prisma.$transaction([prisma.payment.update({ where: { id: payment!.id }, data: { status: "CANCELLED" } }), prisma.order.update({ where: { id: order.id }, data: { status: "CANCELLED" } })]);
      const flagged = reconciliations().length;
      assert.equal((await deliver(transaction(order, payment!))).json.result, "ignored");
      const after = await reload(order.id);
      assert.equal(after.status, "CANCELLED");
      assert.equal(after.payments[0].status, "CANCELLED");
      assert.equal(reconciliations().length, flagged + 1);
      assert.equal((reconciliations().at(-1)![1] as { reason: string }).reason, "transition_not_allowed");
    });

    it("a pending notification keeps the payment pending and confirms nothing", async () => {
      const { order, payment } = await placeOnline();
      assert.equal((await deliver(transaction(order, payment!, { success: false, pending: true }))).json.result, "processed");
      const after = await reload(order.id);
      assert.equal(after.status, "PENDING");
      assert.equal(after.payments[0].status, "PENDING");
    });

    it("an authorization that was not captured does not collect the order", async () => {
      const { order, payment } = await placeOnline();
      assert.equal((await deliver(transaction(order, payment!, { is_auth: true, is_capture: false }))).json.result, "processed");
      const after = await reload(order.id);
      assert.equal(after.payments[0].status, "AUTHORIZED");
      assert.equal(after.payments[0].paidAt, null);
      assert.equal(after.status, "PENDING", "the order is not confirmed by an authorization");
    });
  });

  /* ===================================================================== 6. refunds stay unsupported */
  describe("6. refunds are not executed, and refund callbacks cannot start a refund workflow", () => {
    it("never calls a refund endpoint while handling any callback", async () => {
      const { order, payment } = await placeOnline();
      await deliver(transaction(order, payment!));
      await deliver(transaction(order, payment!, { is_refunded: true, refunded_amount_cents: cents(order) }));
      assert.equal(paymobCalls.some((call) => /refund|void|capture/i.test(call.url)), false);
      assert.equal(paymobCalls.every((call) => call.url === "https://accept.paymob.test/v1/intention/"), true, "the only outbound call Nexora ever makes is intention creation");
    });

    it("a provider-side refund of either size is only REPORTED: the payment keeps its last verified state (Phase 5.1)", async () => {
      for (const refunded of [(order: { totalPrice: { toFixed(n: number): string } }) => cents(order), () => 2500]) {
        const { order, payment } = await placeOnline();
        await deliver(transaction(order, payment!));
        const flagged = reconciliations().length;
        const paid = (await reload(order.id)).payments[0].events[0].providerEventId.split(":")[1];
        assert.equal((await deliver(transaction(order, payment!, { id: Number(paid), is_refunded: true, refunded_amount_cents: refunded(order) }))).json.result, "ignored");
        assert.equal((await reload(order.id)).payments[0].status, "PAID", "neither REFUNDED nor PARTIALLY_REFUNDED can be concluded from authenticated data");
        assert.equal(reconciliations().length, flagged + 1);
      }
    });

    it("a refund notice for a payment that was never paid changes no status and is flagged", async () => {
      const { order, payment } = await placeOnline();
      const flagged = reconciliations().length;
      assert.equal((await deliver(transaction(order, payment!, { is_refunded: true, refunded_amount_cents: cents(order) }))).json.result, "ignored");
      const after = await reload(order.id);
      assert.equal(after.status, "PENDING");
      assert.equal(after.payments[0].status, "PENDING");
      assert.equal(reconciliations().length, flagged + 1);
    });

    it("a refund/void/capture child transaction is acknowledged and applied to nothing", async () => {
      const { order, payment } = await placeOnline();
      await deliver(transaction(order, payment!));
      const before = await snapshot(order.id);
      for (const flags of [{ has_parent_transaction: true }, { has_parent_transaction: true, is_refunded: true }, { has_parent_transaction: true, is_voided: true }]) {
        assert.deepEqual((await deliver(transaction(order, payment!, flags))).json, { accepted: true, result: "ignored" });
      }
      assert.equal(await snapshot(order.id), before, "no event, no status change, paidAt untouched");
    });

    it("an unsigned child-transaction is rejected like any other forgery", async () => {
      const { order, payment } = await placeOnline();
      assert.equal((await deliver(transaction(order, payment!, { has_parent_transaction: true }), { hmac: "0".repeat(128) })).status, 400);
    });

    it("a non-transaction callback (saved-card TOKEN) is acknowledged and applied to nothing", async () => {
      const { order, payment } = await placeOnline();
      const before = await snapshot(order.id);
      const result = await deliver({ token: "tok_fixture", order_id: payment!.providerPaymentId, masked_pan: "xxxx-2346" }, { type: "TOKEN", hmac: null });
      assert.deepEqual(result, { status: 200, json: { accepted: true, result: "ignored" } });
      assert.equal(await snapshot(order.id), before);
    });
  });

  /* ===================================================================== 7. provider failures at checkout */
  describe("7. provider initialization failure and recovery", () => {
    for (const mode of ["fail", "throw"] as const) {
      it(`Paymob ${mode === "fail" ? "answering 503" : "being unreachable"}: the order is saved once, the attempt fails, the customer is told, and a retry works`, async () => {
        const userId = await makeUser(`init-${mode}`);
        const cart = await cartFor(userId);
        const checkoutKey = randomUUID();
        paymobMode = mode;
        let placed: Awaited<ReturnType<typeof submit>>;
        try { placed = await submit(userId, { checkoutKey }); } finally { paymobMode = "ok"; }
        // Phase 4F behavior, unchanged: the checkout form shows a curated error; it does not redirect.
        assert.equal(placed.redirectTo, undefined);
        assert.match(placed.state?.error ?? "", /couldn't start Paymob checkout/);
        const order = await prisma.order.findUniqueOrThrow({ where: { userId_checkoutKey: { userId, checkoutKey } }, include: { payments: true } });
        assert.equal(order.status, "PENDING");
        assert.equal(order.payments.length, 1);
        assert.equal(order.payments[0].status, "FAILED");
        assert.equal(order.payments[0].providerPaymentId, null);
        assert.equal(order.payments[0].checkoutUrl, null);
        assert.equal(await stockOf(cart.variantId), 4, "stock stays reserved once");
        assert.equal(await prisma.order.count({ where: { userId } }), 1, "a failed Payment Intention never creates another order");
        assert.equal(view.onlinePaymentView(order, order.payments[0]).action, "retry");

        // Re-submitting the same checkout key resolves to the saved order (where the retry is offered), with no second order.
        const replay = await submit(userId, { checkoutKey });
        assert.equal(replay.redirectTo, `/order/${order.id}`);
        assert.equal(await prisma.order.count({ where: { userId } }), 1);
        assert.equal((await reload(order.id)).payments.length, 1, "the replay creates no second payment row");

        // The retry, once Paymob is back, uses the committed total on the same order.
        const form = new FormData(); form.set("orderId", order.id); form.set("idempotencyKey", randomUUID());
        const target = await sessionUser.run(userId, async () => { try { await orderActions.retryPaymobPaymentAction(form); } catch (error) { return /^NEXT_REDIRECT;[^;]*;([^;]+);/.exec((error as { digest?: string }).digest ?? "")![1]; } });
        assert.match(target!, /unifiedcheckout/);
        assert.equal(JSON.parse(paymobCalls.at(-1)!.body).amount, cents(order));
        assert.equal(await prisma.order.count({ where: { userId } }), 1);
        assert.equal(await stockOf(cart.variantId), 4);
        assert.equal((await reload(order.id)).payments.length, 2);
      });
    }

    it("the failure is logged without the provider's response body, the secret key or any customer data", async () => {
      const before = errorLog.length;
      const userId = await makeUser("init-log");
      await cartFor(userId);
      paymobMode = "fail";
      try { await submit(userId, { deliveryNotes: "private note ZZ-991" }); } finally { paymobMode = "ok"; }
      const logged = JSON.stringify(errorLog.slice(before));
      assert.match(logged, /commerce\.payment\.creation_failed/);
      for (const sensitive of ["sk_test_phase5_secret", "provider down", "ZZ-991", "Tahrir", "+201001234567", "@example.com"]) assert.equal(logged.includes(sensitive), false, sensitive);
    });
  });

  /* ===================================================================== 8. hosted checkout return flow */
  describe("8. the browser return never proves payment", () => {
    it("customer returns before the webhook: the page resolves their own order from Paymob's `order` id and shows the persisted state; refreshing changes nothing", async () => {
      const { order, payment, userId } = await placeOnline();
      const before = await snapshot(order.id);
      const params = { id: "991122", pending: "false", amount_cents: String(cents(order)), success: "true", order: payment!.providerPaymentId!, currency: "EGP", hmac: "irrelevant" };
      for (let visit = 0; visit < 3; visit++) assert.equal(await visitReturn(userId, params), `/order/${order.id}`);
      assert.equal(await snapshot(order.id), before, "success=true in the URL did not mark anything paid");
      const state = await reload(order.id);
      assert.equal(state.status, "PENDING");
      assert.equal(state.payments[0].status, "PENDING");
      const shown = view.onlinePaymentView(state, state.payments[0]);
      assert.equal(shown.awaitingConfirmation, true);
      assert.equal(shown.action, "resume");
      assert.equal(shown.resumeUrl, payment!.checkoutUrl);
    });

    it("the same page, after the authenticated webhook, shows the final state", async () => {
      const { order, payment, userId } = await placeOnline();
      await visitReturn(userId, { order: payment!.providerPaymentId! });
      await deliver(transaction(order, payment!));
      assert.equal(await visitReturn(userId, { order: payment!.providerPaymentId! }), `/order/${order.id}`);
      const state = await reload(order.id);
      assert.equal(state.status, "CONFIRMED");
      assert.equal(view.onlinePaymentView(state, state.payments[0]).action, "none");
      assert.equal(view.onlinePaymentView(state, state.payments[0]).awaitingConfirmation, false);
    });

    it("a failed payment: the return page shows the failed state and offers a retry", async () => {
      const { order, payment, userId } = await placeOnline();
      await deliver(transaction(order, payment!, { success: false, error_occured: true }));
      assert.equal(await visitReturn(userId, { order: payment!.providerPaymentId!, success: "false" }), `/order/${order.id}`);
      const state = await reload(order.id);
      assert.equal(view.onlinePaymentView(state, state.payments[0]).action, "retry");
    });

    it("with several online orders, the right one is shown (not just the latest)", async () => {
      const userId = await makeUser("many");
      const older = await placeOnline({}, userId);
      const newer = await placeOnline({}, userId);
      assert.equal(await visitReturn(userId, { order: older.payment!.providerPaymentId! }), `/order/${older.order.id}`);
      assert.equal(await visitReturn(userId, { order: newer.payment!.providerPaymentId! }), `/order/${newer.order.id}`);
      assert.equal(await visitReturn(userId, { merchant_order_id: older.order.orderNumber }), `/order/${older.order.id}`);
      assert.equal(await visitReturn(userId, { order: older.order.orderNumber }), `/order/${older.order.id}`);
      assert.equal(await visitReturn(userId, {}), "/account/orders", "Phase 5.1: with no reference nothing is guessed, not even the latest online order");
    });

    it("another customer's order cannot be reached, by either identifier", async () => {
      const owner = await placeOnline();
      const intruder = await makeUser("intruder");
      assert.equal(await visitReturn(intruder, { order: owner.payment!.providerPaymentId! }), "/account/orders");
      assert.equal(await visitReturn(intruder, { merchant_order_id: owner.order.orderNumber }), "/account/orders");
      assert.equal(await visitReturn(intruder, { order: owner.order.orderNumber }), "/account/orders");
    });

    it("unknown, malformed or repeated references fall back to the order list, never to a guess", async () => {
      const { userId } = await placeOnline();
      for (const params of [{ order: "999999999999" }, { order: "NX-ZZZZZZZZZZZZ" }, { order: "abc" }, { order: ["1", "2"] }, { order: "1; DROP TABLE" }, { merchant_order_id: "../../etc" }, { order: "9".repeat(40) }]) {
        assert.equal(await visitReturn(userId, params as Record<string, string | string[] | undefined>), "/account/orders", JSON.stringify(params));
      }
    });

    it("a signed-out visitor is sent to sign in and nothing is looked up", async () => {
      assert.equal(await visitReturn(null, { order: "1" }), "/auth/signin?callbackUrl=/account/orders");
    });

    it("the return handling is read-only: it never changes a payment, an order or an event", async () => {
      const { order, payment, userId } = await placeOnline();
      const before = await snapshot(order.id);
      await visitReturn(userId, { order: payment!.providerPaymentId!, success: "true", pending: "false", is_refunded: "false", amount_cents: "1" });
      await returnOrder.findReturnOrderId(userId, { order: payment!.providerPaymentId! });
      assert.equal(await snapshot(order.id), before);
    });
  });

  /* ===================================================================== 9. abandoned and stalled attempts */
  describe("9. abandoned and stalled attempts", () => {
    it("an abandoned hosted checkout stays pending (Paymob sends no callback), keeps its stock, and can be resumed", async () => {
      const { order, payment, cart } = await placeOnline();
      const state = await reload(order.id);
      assert.equal(state.status, "PENDING");
      assert.equal(state.payments[0].status, "PENDING");
      assert.equal(await stockOf(cart.variantId), 4);
      const shown = view.onlinePaymentView(state, state.payments[0]);
      assert.equal(shown.action, "resume");
      assert.equal(shown.resumeUrl, payment!.checkoutUrl);
    });

    it("an attempt that claimed the call but never stored a result becomes retryable after the stall window", async () => {
      const { order, payment, userId } = await placeOnline();
      await prisma.payment.update({ where: { id: payment!.id }, data: { providerPaymentId: null, checkoutUrl: null, initiationStartedAt: new Date(Date.now() - 10 * 60_000) } });
      const state = await reload(order.id);
      assert.equal(view.onlinePaymentView(state, state.payments[0]).action, "retry");
      const form = new FormData(); form.set("orderId", order.id); form.set("idempotencyKey", randomUUID());
      await sessionUser.run(userId, async () => { try { await orderActions.retryPaymobPaymentAction(form); } catch { /* redirect */ } });
      const after = await reload(order.id);
      assert.equal(after.payments.length, 2);
      assert.equal(after.payments[1].status, "PENDING");
      assert.ok(after.payments[1].checkoutUrl);
      assert.equal(await prisma.order.count({ where: { userId } }), 1);
    });
  });
});
