// Phase 4F: checkout-key replay versus the explicit "save this address" step.
//
// THE QUESTION (found by the 4F audit of 4E): `placeOrderAction` runs `createOrder`, then `saveCheckoutAddress`.
// `createOrder` returns the EXISTING order when the same checkout key is submitted again, but it does not say
// whether the order is new or a replay, and the save used the SUBMITTED address, not the committed one. So a
// replay carrying a different address plus `saveAddress=true` could save an address the order does not have.
//
// WHAT IS REAL: Prisma, PostgreSQL (real transactions, serializable isolation, row locks, genuinely parallel
// connections), the address data layer and the REAL `placeOrderAction`, including the real Paymob provider
// code path. WHAT IS SIMULATED: only the framework boundary (`server-only`, `next/cache`, `@/auth`) and the
// network call to Paymob (`globalThis.fetch` is replaced with a recorder that either answers or fails).
// Nothing here proves browser behavior. Skipped when TEST_DATABASE_URL is unset; every migration must be applied.
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { after, before, describe, it } from "node:test";

const databaseUrl = process.env.TEST_DATABASE_URL;

type PrismaClientT = InstanceType<typeof import("../../lib/generated/prisma/client").PrismaClient>;
type OrderActions = typeof import("../../lib/actions/order.actions");
type AddressInput = Parameters<typeof import("../../lib/addresses/address-book").createAddress>[1];

const sessionUser = new AsyncLocalStorage<string | null>();
const realFetch = globalThis.fetch;

describe("Phase 4F checkout replay and address saving (real database)", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, () => {
  let prisma: PrismaClientT;
  let pool: { end(): Promise<void> };
  let orderActions: OrderActions;
  let book: typeof import("../../lib/addresses/address-book");

  const suffix = randomUUID().slice(0, 8);
  let counter = 0;
  const created = { users: [] as string[], orders: [] as string[], products: [] as string[], variants: [] as string[], categories: [] as string[] };

  // ---- the simulated Paymob endpoint ---------------------------------------------------------------
  type PaymobCall = { url: string; body: string };
  const paymobCalls: PaymobCall[] = [];
  let paymobMode: "ok" | "fail" = "ok";
  const fakeFetch: typeof fetch = async (input, init) => {
    paymobCalls.push({ url: String(input), body: typeof init?.body === "string" ? init.body : "" });
    if (paymobMode === "fail") return new Response("provider down", { status: 503 });
    // A fresh provider id per call, like the real provider (the database enforces one payment per provider id).
    return new Response(JSON.stringify({ client_secret: "secret-abc", intention_order_id: `${suffix}${++counter}`.replace(/\D/g, "") || ++counter }), { status: 201, headers: { "Content-Type": "application/json" } });
  };

  before(async () => {
    process.env.DATABASE_URL = databaseUrl;
    // The Paymob path is enabled for this whole file (COD keeps working): set before the environment is first read.
    Object.assign(process.env, {
      PAYMENT_PROVIDER: "PAYMOB", PAYMOB_BASE_URL: "https://accept.paymob.test", PAYMOB_SECRET_KEY: "sk_test_replay", PAYMOB_PUBLIC_KEY: "pk_test_replay",
      PAYMOB_HMAC_SECRET: "hmac_test_replay", PAYMOB_INTEGRATION_ID: "424242",
    });
    const req = createRequire(__filename);
    const stub = (id: string, exports: unknown) => {
      const file = id.startsWith(".") || path.isAbsolute(id) ? id : req.resolve(id);
      req.cache[file] = { id: file, filename: file, loaded: true, exports } as never;
    };
    stub("server-only", {});
    stub("next/cache", { revalidatePath() {}, updateTag() {}, revalidateTag() {}, unstable_cache: (fn: unknown) => fn, cacheTag() {}, cacheLife() {} });
    stub(path.resolve(__dirname, "../../auth.ts"), { auth: async () => { const id = sessionUser.getStore(); return id ? { user: { id } } : null; } });
    const [{ Pool }, { PrismaPg }, { PrismaClient }, orderModule, bookModule] = await Promise.all([
      import("pg"), import("@prisma/adapter-pg"), import("../../lib/generated/prisma/client"),
      import("../../lib/actions/order.actions"), import("../../lib/addresses/address-book"),
    ]);
    const p = new Pool({ connectionString: databaseUrl, max: 12 });
    pool = p;
    prisma = new PrismaClient({ adapter: new PrismaPg(p) });
    orderActions = orderModule;
    book = bookModule;
    created.categories.push((await prisma.category.create({ data: { name: `Replay ${suffix}`, slug: `replay-${suffix}`, status: "ACTIVE" } })).id);
    globalThis.fetch = fakeFetch;
  });

  after(async () => {
    globalThis.fetch = realFetch;
    // Orders that ended in a redirect to the provider are not tracked individually: clean up by customer.
    const orderIds = (await prisma.order.findMany({ where: { userId: { in: created.users } }, select: { id: true } })).map((order) => order.id);
    await prisma.paymentEvent.deleteMany({ where: { payment: { orderId: { in: orderIds } } } });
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
    const user = await prisma.user.create({ data: { email: `replay-${label}-${suffix}-${n}@example.com`, name: `Replay ${label} ${n}`, role: "USER" } });
    created.users.push(user.id);
    return user.id;
  }
  const input = (over: Partial<AddressInput> = {}): AddressInput => ({ fullName: "Nora Ali", address: "12 Tahrir St", city: "Cairo", postalCode: "11511", country: "Egypt", ...over });
  const addAddress = (userId: string, over: Partial<AddressInput> = {}) => book.createAddress(userId, input(over), { fields: { state: "absent" }, makeDefault: false });
  const rows = (userId: string) => prisma.address.findMany({ where: { userId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  const streets = async (userId: string) => (await rows(userId)).map((row) => row.address);

  async function cartFor(userId: string) {
    const n = ++counter;
    const product = await prisma.product.create({ data: { name: `Replay Product ${suffix}-${n}`, slug: `replay-product-${suffix}-${n}`, description: "Replay test", shortDescription: "Replay test", brand: "Nexora", price: "100.00", categoryId: created.categories[0], status: "ACTIVE" } });
    created.products.push(product.id);
    const variant = await prisma.productVariant.create({ data: { productId: product.id, sku: `REPLAY-${suffix}-${n}`, name: "Default", price: "100.00", stock: 5, status: "ACTIVE", isDefault: true } });
    created.variants.push(variant.id);
    const items = [{ productId: product.id, variantId: variant.id, sku: variant.sku, variantName: variant.name, name: product.name, slug: product.slug, image: "/test.jpg", price: variant.price.toString(), quantity: 1 }];
    const existing = await prisma.cart.findFirst({ where: { userId } });
    if (existing) await prisma.cart.update({ where: { id: existing.id }, data: { items } });
    else await prisma.cart.create({ data: { userId, sessionCartId: `replay-session-${suffix}-${++counter}`, itemsPrice: "0.00", totalPrice: "0.00", shippingPrice: "0.00", taxPrice: "0.00", discountPrice: "0.00", currency: "EGP", items } });
    return { variantId: variant.id };
  }

  const FORM = { fullName: "Nora Ali", address: "12 Tahrir St", city: "Cairo", postalCode: "11511", country: "Egypt", phone: "+201001234567" };
  type Placed = { orderId?: string; addressSave?: string; redirectTo?: string; state?: Awaited<ReturnType<OrderActions["placeOrderAction"]>> };
  async function place(userId: string, fields: Record<string, string>): Promise<Placed> {
    const form = new FormData();
    for (const [k, v] of Object.entries({ paymentMethod: "COD", shippingMethod: "STANDARD", checkoutKey: randomUUID(), ...FORM, ...fields })) form.set(k, v);
    try {
      return { state: await sessionUser.run(userId, () => orderActions.placeOrderAction({}, form)) };
    } catch (error) {
      const digest = (error as { digest?: string }).digest ?? "";
      const match = /^NEXT_REDIRECT;[^;]*;([^;]+);/.exec(digest);
      if (!match) throw error;
      const target = match[1];
      const own = /^\/order\/([0-9a-f-]{36})(?:\?addressSave=(\w+))?$/.exec(target);
      if (own) { created.orders.push(own[1]); return { orderId: own[1], addressSave: own[2], redirectTo: target }; }
      return { redirectTo: target };
    }
  }
  const orderByKey = (userId: string, checkoutKey: string) => prisma.order.findUnique({ where: { userId_checkoutKey: { userId, checkoutKey } }, include: { payments: true } });
  const snapshotAddress = async (orderId: string) => ((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).shippingAddress as { address: string }).address;
  const orderCount = (userId: string) => prisma.order.count({ where: { userId } });

  /* ===================================================================== 1. the reported scenario */
  describe("1. same checkout key, different address, explicit save (the reported scenario)", () => {
    it("steps 1-6: the replay returns order A, and address B must NOT be saved", async () => {
      const userId = await makeUser("scenario");
      await addAddress(userId, { address: "1 Existing Street" });
      await cartFor(userId);
      const key = randomUUID();

      // 1-2. The first request commits an order with address A (its response is "lost": we ignore it).
      const first = await place(userId, { checkoutKey: key, address: "10 Address A Street" });
      assert.ok(first.orderId);
      const before = await rows(userId);

      // 3-4. The customer changes the address to B and explicitly ticks "save".
      const replay = await place(userId, { checkoutKey: key, address: "20 Address B Street", saveAddress: "true" });

      // 5. The same key returns the original order, whose snapshot is A.
      assert.equal(replay.orderId, first.orderId);
      assert.equal(await snapshotAddress(first.orderId!), "10 Address A Street");
      assert.equal(await orderCount(userId), 1);
      // 6. B must not have been saved: it is not the address of the order this request resolved to.
      assert.deepEqual(await rows(userId), before, "the address book is unchanged");
      assert.equal((await streets(userId)).includes("20 Address B Street"), false);
      assert.equal(replay.addressSave, "differs", "and the customer is told why nothing was saved");
    });

    it("the same replay with the save box off changes nothing at all", async () => {
      const userId = await makeUser("scenario-off");
      await addAddress(userId);
      await cartFor(userId);
      const key = randomUUID();
      const first = await place(userId, { checkoutKey: key, address: "10 Address A Street" });
      const before = await rows(userId);
      const replay = await place(userId, { checkoutKey: key, address: "20 Address B Street" });
      assert.equal(replay.orderId, first.orderId);
      assert.equal(replay.addressSave, undefined);
      assert.equal(await snapshotAddress(first.orderId!), "10 Address A Street", "the committed snapshot is immutable");
      assert.deepEqual(await rows(userId), before);
    });
  });

  /* ===================================================================== 2. legitimate saving is preserved */
  describe("2. legitimate explicit saving is preserved", () => {
    it("same key, same address, save enabled on the first request: saved once; the replay finds it already saved", async () => {
      const userId = await makeUser("same");
      await addAddress(userId);
      await cartFor(userId);
      const key = randomUUID();
      const first = await place(userId, { checkoutKey: key, address: "30 Same Street", saveAddress: "true" });
      const replay = await place(userId, { checkoutKey: key, address: "30 Same Street", saveAddress: "true" });
      assert.equal(first.addressSave, "saved");
      assert.equal(replay.orderId, first.orderId);
      assert.equal(replay.addressSave, "exists");
      assert.equal(await orderCount(userId), 1);
      assert.equal((await streets(userId)).filter((street) => street === "30 Same Street").length, 1);
    });

    it("an interrupted save followed by a retry: the order exists without its address, the retry completes the save", async () => {
      const userId = await makeUser("interrupted");
      await addAddress(userId);
      await cartFor(userId);
      const key = randomUUID();
      // The first request committed the order, then "crashed" before saving: the state is an order and no address.
      const first = await place(userId, { checkoutKey: key, address: "40 Interrupted Street", saveAddress: "false" });
      assert.equal((await streets(userId)).includes("40 Interrupted Street"), false);
      // The customer retries with the same key, the same address, and now opts in.
      const retry = await place(userId, { checkoutKey: key, address: "40 Interrupted Street", saveAddress: "true" });
      assert.equal(retry.orderId, first.orderId);
      assert.equal(retry.addressSave, "saved");
      assert.equal(await orderCount(userId), 1);
      assert.equal((await streets(userId)).filter((street) => street === "40 Interrupted Street").length, 1);
    });

    it("a save that really failed (database rejects the row) is completed by the retry once the cause is gone", async () => {
      const userId = await makeUser("failed-then-retry");
      await addAddress(userId);
      await cartFor(userId);
      const key = randomUUID();
      await prisma.$executeRawUnsafe(`ALTER TABLE "Address" ADD CONSTRAINT "tmp_replay_${suffix}" CHECK ("address" <> '50 Blocked Street') NOT VALID`);
      let first: Placed;
      try { first = await place(userId, { checkoutKey: key, address: "50 Blocked Street", saveAddress: "true" }); }
      finally { await prisma.$executeRawUnsafe(`ALTER TABLE "Address" DROP CONSTRAINT "tmp_replay_${suffix}"`); }
      assert.equal(first.addressSave, "failed");
      const retry = await place(userId, { checkoutKey: key, address: "50 Blocked Street", saveAddress: "true" });
      assert.equal(retry.orderId, first.orderId);
      assert.equal(retry.addressSave, "saved");
      assert.equal(await orderCount(userId), 1);
    });

    it("what is saved is exactly what the order holds, pin included (the committed snapshot is the source)", async () => {
      const userId = await makeUser("exact");
      await addAddress(userId);
      await cartFor(userId);
      const key = randomUUID();
      const pin = { latitude: "30.0444", longitude: "31.2357", formattedAddress: "60 Exact Street, Cairo", placeId: "exact-place" };
      const first = await place(userId, { checkoutKey: key, address: "60 Exact Street", ...pin });
      const retry = await place(userId, { checkoutKey: key, address: "60 Exact Street", ...pin, saveAddress: "true" });
      assert.equal(retry.addressSave, "saved");
      const saved = (await rows(userId)).find((row) => row.address === "60 Exact Street")!;
      assert.equal(saved.latitude, 30.0444);
      assert.equal(saved.placeId, "exact-place");
      const snapshot = (await prisma.order.findUniqueOrThrow({ where: { id: first.orderId } })).shippingAddress as Record<string, unknown>;
      assert.equal(snapshot.latitude, saved.latitude);
      assert.equal(snapshot.longitude, saved.longitude);
    });

    it("a replay whose only differences are the pin or a different phone is NOT the committed address and saves nothing", async () => {
      const userId = await makeUser("pin-differs");
      await addAddress(userId);
      await cartFor(userId);
      const key = randomUUID();
      await place(userId, { checkoutKey: key, address: "70 Pin Street", latitude: "30.0444", longitude: "31.2357" });
      const before = await rows(userId);
      const noPin = await place(userId, { checkoutKey: key, address: "70 Pin Street", saveAddress: "true" });
      const otherPhone = await place(userId, { checkoutKey: key, address: "70 Pin Street", latitude: "30.0444", longitude: "31.2357", phone: "+201555555555", saveAddress: "true" });
      assert.equal(noPin.addressSave, "differs");
      assert.equal(otherPhone.addressSave, "differs");
      assert.deepEqual(await rows(userId), before);
    });

    it("delivery notes alone never make a replay 'different' (notes are never part of the saved address)", async () => {
      const userId = await makeUser("notes-same");
      await addAddress(userId);
      await cartFor(userId);
      const key = randomUUID();
      await place(userId, { checkoutKey: key, address: "80 Notes Street", deliveryNotes: "first note" });
      const retry = await place(userId, { checkoutKey: key, address: "80 Notes Street", deliveryNotes: "a different note", saveAddress: "true" });
      assert.equal(retry.addressSave, "saved");
    });
  });

  /* ===================================================================== 3. Paymob */
  describe("3. Paymob initialization failure followed by a retry with the same key", () => {
    it("a failed initialization saves nothing; the retry reuses the order and payment, then saves the address that matches", async () => {
      const userId = await makeUser("paymob-retry");
      await addAddress(userId);
      await cartFor(userId);
      const key = randomUUID();

      paymobMode = "fail";
      paymobCalls.length = 0;
      const first = await place(userId, { checkoutKey: key, paymentMethod: "PAYMOB", address: "90 Paymob Street", saveAddress: "true" });
      assert.equal(first.orderId, undefined);
      assert.match(first.state?.error ?? "", /couldn't start Paymob checkout/);
      assert.equal(paymobCalls.length, 1);
      const orderAfterFailure = await orderByKey(userId, key);
      assert.ok(orderAfterFailure, "the order was committed and is retryable");
      assert.equal(orderAfterFailure.status, "PENDING");
      assert.equal(orderAfterFailure.payments.length, 1);
      assert.equal(orderAfterFailure.payments[0].status, "FAILED");
      assert.equal((await streets(userId)).includes("90 Paymob Street"), false, "no address is saved when checkout could not start");

      paymobMode = "ok";
      const retry = await place(userId, { checkoutKey: key, paymentMethod: "PAYMOB", address: "90 Paymob Street", saveAddress: "true" });
      assert.equal(retry.orderId, orderAfterFailure.id, "the retry resolves to the same order");
      assert.equal(retry.addressSave, "saved");
      assert.equal(await orderCount(userId), 1);
      const payments = await prisma.payment.findMany({ where: { orderId: orderAfterFailure.id } });
      assert.equal(payments.length, 1, "no second payment row is created by the replay");
      assert.equal(payments[0].amount.toString(), orderAfterFailure.totalPrice.toString(), "the payment amount is unchanged");
      assert.equal((await streets(userId)).filter((street) => street === "90 Paymob Street").length, 1);
    });

    it("the same retry with a DIFFERENT address saves nothing and cannot change the order", async () => {
      const userId = await makeUser("paymob-retry-differs");
      await addAddress(userId);
      await cartFor(userId);
      const key = randomUUID();
      paymobMode = "fail";
      await place(userId, { checkoutKey: key, paymentMethod: "PAYMOB", address: "91 Original Street", saveAddress: "true" });
      paymobMode = "ok";
      const before = await rows(userId);
      const retry = await place(userId, { checkoutKey: key, paymentMethod: "PAYMOB", address: "92 Changed Street", saveAddress: "true" });
      assert.equal(retry.addressSave, "differs");
      assert.deepEqual(await rows(userId), before);
      const order = (await orderByKey(userId, key))!;
      assert.equal(await snapshotAddress(order.id), "91 Original Street");
      assert.equal(await orderCount(userId), 1);
    });

    it("a successful Paymob checkout with save enabled saves the address and redirects to the provider (no notice is shown there)", async () => {
      const userId = await makeUser("paymob-ok");
      await addAddress(userId);
      await cartFor(userId);
      paymobMode = "ok";
      const result = await place(userId, { paymentMethod: "PAYMOB", address: "93 Provider Street", saveAddress: "true" });
      assert.equal(result.orderId, undefined, "the customer leaves for the hosted checkout");
      assert.match(result.redirectTo ?? "", /^https:\/\/accept\.paymob\.test\/unifiedcheckout\/\?publicKey=pk_test_replay&clientSecret=secret-abc$/);
      assert.equal(result.redirectTo?.includes("addressSave"), false, "the outcome limitation on the provider redirect path");
      assert.equal((await streets(userId)).filter((street) => street === "93 Provider Street").length, 1, "the address is still saved");
    });

    it("the payload sent to Paymob never contains delivery notes, and saving an address changes neither amount nor payment state", async () => {
      const userId = await makeUser("paymob-boundary");
      await addAddress(userId);
      await cartFor(userId);
      paymobMode = "ok";
      paymobCalls.length = 0;
      const secret = "GATE-CODE-7731-DO-NOT-SHARE";
      const result = await place(userId, { paymentMethod: "PAYMOB", address: "94 Boundary Street", deliveryNotes: secret, saveAddress: "true" });
      assert.ok(result.redirectTo?.startsWith("https://accept.paymob.test/"));
      assert.equal(paymobCalls.length, 1);
      assert.equal(paymobCalls[0].body.includes(secret), false, "delivery notes are not sent to the payment provider");
      assert.equal(paymobCalls[0].body.toLowerCase().includes("deliverynotes"), false);
      const sent = JSON.parse(paymobCalls[0].body) as { amount: number };
      const order = await prisma.order.findFirstOrThrow({ where: { userId }, include: { payments: true } });
      assert.equal(sent.amount, Math.round(Number(order.totalPrice) * 100), "the amount sent is the server-computed order total");
      assert.equal(order.payments.length, 1);
      assert.equal(order.payments[0].status, "PENDING");
      assert.equal(order.payments[0].amount.toString(), order.totalPrice.toString());
      assert.equal(order.totalPrice.toString(), "175");
      assert.equal(((order.shippingAddress as Record<string, unknown>).deliveryNotes), secret, "the notes are in the snapshot only");
      assert.equal(JSON.stringify(await rows(userId)).includes(secret), false, "and never in the address book");
    });
  });

  /* ===================================================================== 4. concurrency */
  describe("4. concurrent duplicate submissions of one checkout", () => {
    it("the same address six times at once: one order, one stock deduction, exactly one new saved address", async () => {
      const userId = await makeUser("race-same");
      await addAddress(userId);
      const { variantId } = await cartFor(userId);
      const key = randomUUID();
      const results = await Promise.all(Array.from({ length: 6 }, () => place(userId, { checkoutKey: key, address: "100 Race Street", saveAddress: "true" })));
      assert.equal(await orderCount(userId), 1);
      assert.equal((await prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } })).stock, 4, "stock deducted once");
      assert.equal(await prisma.payment.count({ where: { order: { userId } } }), 1);
      assert.equal((await streets(userId)).filter((street) => street === "100 Race Street").length, 1);
      for (const result of results) {
        // Each request either resolved to the one order, or was told another request was in progress.
        assert.ok(result.orderId || /processed at the same time/.test(result.state?.error ?? ""), JSON.stringify(result).slice(0, 200));
        if (result.orderId) assert.ok(["saved", "exists"].includes(result.addressSave ?? ""));
      }
      assert.ok(results.some((result) => result.orderId));
    });

    it("two different addresses at once under one key: only the address of the committed order can ever be saved", async () => {
      for (let round = 0; round < 4; round++) {
        const userId = await makeUser(`race-diff-${round}`);
        await addAddress(userId);
        await cartFor(userId);
        const key = randomUUID();
        const results = await Promise.all([
          place(userId, { checkoutKey: key, address: "201 Address A Street", saveAddress: "true" }),
          place(userId, { checkoutKey: key, address: "202 Address B Street", saveAddress: "true" }),
          place(userId, { checkoutKey: key, address: "201 Address A Street", saveAddress: "true" }),
          place(userId, { checkoutKey: key, address: "202 Address B Street", saveAddress: "true" }),
        ]);
        assert.equal(await orderCount(userId), 1);
        const order = (await orderByKey(userId, key))!;
        const committed = await snapshotAddress(order.id);
        const loser = committed === "201 Address A Street" ? "202 Address B Street" : "201 Address A Street";
        const saved = await streets(userId);
        assert.equal(saved.includes(loser), false, `round ${round}: the address that lost the race is never saved`);
        assert.equal(saved.filter((street) => street === committed).length, 1, `round ${round}: the committed address is saved exactly once`);
        for (const result of results) if (result.orderId) assert.ok(["saved", "exists", "differs"].includes(result.addressSave ?? ""), `round ${round}`);
      }
    });
  });

  /* ===================================================================== 5. unchanged behavior */
  describe("5. idempotency, stock and payment are unchanged", () => {
    it("a plain replay (no save) neither creates an order or payment nor changes stock, the snapshot or the totals", async () => {
      const userId = await makeUser("plain");
      const { variantId } = await cartFor(userId);
      const key = randomUUID();
      const first = await place(userId, { checkoutKey: key, deliveryNotes: "first" });
      const order = (await orderByKey(userId, key))!;
      const replay = await place(userId, { checkoutKey: key, deliveryNotes: "second", address: "somewhere else 9" });
      assert.equal(replay.orderId, first.orderId);
      assert.equal(replay.addressSave, undefined);
      assert.equal(await orderCount(userId), 1);
      assert.equal(await prisma.payment.count({ where: { orderId: order.id } }), 1);
      assert.equal((await prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } })).stock, 4);
      const after = (await orderByKey(userId, key))!;
      assert.deepEqual(after.shippingAddress, order.shippingAddress);
      assert.equal(after.totalPrice.toString(), order.totalPrice.toString());
    });

    it("a replay by a DIFFERENT signed-in customer never resolves to someone else's order", async () => {
      const owner = await makeUser("owner");
      const stranger = await makeUser("stranger");
      await cartFor(owner);
      await cartFor(stranger);
      const key = randomUUID();
      const first = await place(owner, { checkoutKey: key, address: "300 Owner Street" });
      const other = await place(stranger, { checkoutKey: key, address: "301 Stranger Street", saveAddress: "true" });
      assert.notEqual(other.orderId, first.orderId, "the key is scoped to the customer");
      assert.equal(await orderCount(owner), 1);
      assert.equal(await orderCount(stranger), 1);
      assert.equal(await snapshotAddress(other.orderId!), "301 Stranger Street");
      assert.equal(await snapshotAddress(first.orderId!), "300 Owner Street");
    });
  });
});
