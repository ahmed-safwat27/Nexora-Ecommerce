// Phase 4F: whole-journey integration checks. Each test combines several Phase 4 features through the REAL
// server code (real `placeOrderAction`, address data layer, PostgreSQL), because individually passing tests do not
// prove that the pieces behave correctly together. Only the framework boundary (`server-only`, `next/cache`,
// `@/auth`) is simulated. What a browser would do is reproduced only as the form values it would submit
// (an address's fields plus its own saved pin); no browser, click, hydration or geocoding is involved.
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { after, before, describe, it } from "node:test";

const databaseUrl = process.env.TEST_DATABASE_URL;

type PrismaClientT = InstanceType<typeof import("../../lib/generated/prisma/client").PrismaClient>;
type OrderActions = typeof import("../../lib/actions/order.actions");
type Book = typeof import("../../lib/addresses/address-book");
type Saved = typeof import("../../lib/checkout/saved-addresses");
type AddressInput = Parameters<Book["createAddress"]>[1];

const sessionUser = new AsyncLocalStorage<string | null>();

describe("Phase 4F checkout journeys (real database)", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, () => {
  let prisma: PrismaClientT;
  let pool: { end(): Promise<void> };
  let orderActions: OrderActions;
  let book: Book;
  let saved: Saved;

  const suffix = randomUUID().slice(0, 8);
  let counter = 0;
  const created = { users: [] as string[], products: [] as string[], variants: [] as string[], categories: [] as string[] };

  before(async () => {
    process.env.DATABASE_URL = databaseUrl;
    const req = createRequire(__filename);
    const stub = (id: string, exports: unknown) => {
      const file = id.startsWith(".") || path.isAbsolute(id) ? id : req.resolve(id);
      req.cache[file] = { id: file, filename: file, loaded: true, exports } as never;
    };
    stub("server-only", {});
    stub("next/cache", { revalidatePath() {}, updateTag() {}, revalidateTag() {}, unstable_cache: (fn: unknown) => fn, cacheTag() {}, cacheLife() {} });
    stub(path.resolve(__dirname, "../../auth.ts"), { auth: async () => { const id = sessionUser.getStore(); return id ? { user: { id } } : null; } });
    const [{ Pool }, { PrismaPg }, { PrismaClient }, orderModule, bookModule, savedModule] = await Promise.all([
      import("pg"), import("@prisma/adapter-pg"), import("../../lib/generated/prisma/client"),
      import("../../lib/actions/order.actions"), import("../../lib/addresses/address-book"), import("../../lib/checkout/saved-addresses"),
    ]);
    const p = new Pool({ connectionString: databaseUrl, max: 8 });
    pool = p;
    prisma = new PrismaClient({ adapter: new PrismaPg(p) });
    orderActions = orderModule; book = bookModule; saved = savedModule;
    created.categories.push((await prisma.category.create({ data: { name: `Journey ${suffix}`, slug: `journey-${suffix}`, status: "ACTIVE" } })).id);
  });

  after(async () => {
    const orderIds = (await prisma.order.findMany({ where: { userId: { in: created.users } }, select: { id: true } })).map((order) => order.id);
    await prisma.notification.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.paymentEvent.deleteMany({ where: { payment: { orderId: { in: orderIds } } } });
    await prisma.payment.deleteMany({ where: { orderId: { in: orderIds } } });
    await prisma.order.deleteMany({ where: { id: { in: orderIds } } });
    await prisma.inventoryTransaction.deleteMany({ where: { variantId: { in: created.variants } } });
    await prisma.cart.deleteMany({ where: { userId: { in: created.users } } });
    await prisma.productVariant.deleteMany({ where: { id: { in: created.variants } } });
    await prisma.product.deleteMany({ where: { id: { in: created.products } } });
    await prisma.category.deleteMany({ where: { id: { in: created.categories } } });
    await prisma.user.deleteMany({ where: { id: { in: created.users } } });
    await prisma.$disconnect();
    await pool.end();
  });

  async function makeUser(label: string, legacy?: unknown) {
    const n = ++counter;
    const user = await prisma.user.create({ data: { email: `journey-${label}-${suffix}-${n}@example.com`, name: `Journey ${label} ${n}`, role: "USER", ...(legacy !== undefined ? { address: legacy as never } : {}) } });
    created.users.push(user.id);
    return user.id;
  }
  const input = (over: Partial<AddressInput> = {}): AddressInput => ({ fullName: "Nora Ali", address: "12 Tahrir St", city: "Cairo", postalCode: "11511", country: "Egypt", ...over });
  const absent = { state: "absent" } as const;
  const pin = (latitude: number, longitude: number, formattedAddress?: string, placeId?: string) => ({ state: "valid", location: { latitude, longitude, ...(formattedAddress ? { formattedAddress } : {}), ...(placeId ? { placeId } : {}) } }) as const;
  const add = (userId: string, over: Partial<AddressInput> = {}, fields: Parameters<Book["createAddress"]>[2]["fields"] = absent, makeDefault = false) =>
    book.createAddress(userId, input(over), { fields, makeDefault });
  const rows = (userId: string) => prisma.address.findMany({ where: { userId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });

  async function cartFor(userId: string) {
    const n = ++counter;
    const product = await prisma.product.create({ data: { name: `Journey Product ${suffix}-${n}`, slug: `journey-product-${suffix}-${n}`, description: "Journey test", shortDescription: "Journey test", brand: "Nexora", price: "100.00", categoryId: created.categories[0], status: "ACTIVE" } });
    created.products.push(product.id);
    const variant = await prisma.productVariant.create({ data: { productId: product.id, sku: `JOURNEY-${suffix}-${n}`, name: "Default", price: "100.00", stock: 5, status: "ACTIVE", isDefault: true } });
    created.variants.push(variant.id);
    const items = [{ productId: product.id, variantId: variant.id, sku: variant.sku, variantName: variant.name, name: product.name, slug: product.slug, image: "/test.jpg", price: variant.price.toString(), quantity: 1 }];
    const existing = await prisma.cart.findFirst({ where: { userId } });
    if (existing) await prisma.cart.update({ where: { id: existing.id }, data: { items } });
    else await prisma.cart.create({ data: { userId, sessionCartId: `journey-session-${suffix}-${++counter}`, itemsPrice: "0.00", totalPrice: "0.00", shippingPrice: "0.00", taxPrice: "0.00", discountPrice: "0.00", currency: "EGP", items } });
    return { variantId: variant.id };
  }

  type Placed = { orderId?: string; addressSave?: string; state?: Awaited<ReturnType<OrderActions["placeOrderAction"]>> };
  async function place(userId: string, fields: Record<string, string>): Promise<Placed> {
    const form = new FormData();
    const defaults = { paymentMethod: "COD", shippingMethod: "STANDARD", checkoutKey: randomUUID(), fullName: "Nora Ali", address: "12 Tahrir St", city: "Cairo", postalCode: "11511", country: "Egypt", phone: "+201001234567" };
    for (const [k, v] of Object.entries({ ...defaults, ...fields })) form.set(k, v);
    try { return { state: await sessionUser.run(userId, () => orderActions.placeOrderAction({}, form)) }; }
    catch (error) {
      const match = /^NEXT_REDIRECT;[^;]*;\/order\/([0-9a-f-]{36})(?:\?addressSave=(\w+))?;/.exec((error as { digest?: string }).digest ?? "");
      if (!match) throw error;
      return { orderId: match[1], addressSave: match[2] };
    }
  }
  const snapshot = async (orderId: string) => (await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).shippingAddress as Record<string, unknown>;

  const withPhone = <T extends { phone: string }>(values: T): T => ({ ...values, phone: values.phone || "+201001234567" });

  /** What the checkout form submits when the customer has chosen `view`: its fields and ITS OWN saved pin. */
  function submissionFor(view: Awaited<ReturnType<Book["listAddresses"]>>[number]): Record<string, string> {
    // Checkout requires a phone; an address saved without one leaves the field empty and the customer types it.
    const values = withPhone(saved.addressViewValues(view));
    const location = saved.locationOfAddress(view);
    return {
      ...values, savedAddressId: view.id,
      ...(location ? { latitude: String(location.latitude), longitude: String(location.longitude), ...(location.formattedAddress ? { formattedAddress: location.formattedAddress } : {}), ...(location.placeId ? { placeId: location.placeId } : {}) } : {}),
    };
  }

  /* ===================================================================== legacy to address book */
  describe("a legacy-only customer", () => {
    it("pre-fills from the legacy address, saves it explicitly as their first address, and is never sent back to legacy data afterwards", async () => {
      const legacy = { fullName: "Legacy Person", address: "1 Legacy Street", city: "Cairo", postalCode: "11511", country: "Egypt", phone: "+201001234567" };
      const userId = await makeUser("legacy", legacy);
      const first = await book.getCheckoutAddressState(userId);
      assert.deepEqual([first.addresses.length, first.initialSelectedAddressId], [0, null]);
      assert.equal(first.prefill?.address, "1 Legacy Street");

      await cartFor(userId);
      const result = await place(userId, { ...legacy, saveAddress: "true" });
      assert.equal(result.addressSave, "saved");
      assert.equal((await rows(userId))[0].isDefault, true, "the first saved address is the default");

      // A stale legacy value (as an old instance would have written it) is now ignored: the Address Book wins.
      await prisma.user.update({ where: { id: userId }, data: { address: { ...legacy, address: "999 Stale Legacy Road" } } });
      const second = await book.getCheckoutAddressState(userId);
      assert.equal(second.addresses.length, 1);
      assert.equal(second.prefill?.address, "1 Legacy Street");
      assert.equal(JSON.stringify(second).includes("Stale"), false);
    });
  });

  /* ===================================================================== switching with pins */
  describe("a customer with several addresses, pins and a switching sequence", () => {
    it("every order carries exactly the address AND the pin of the choice made at that moment (A, B, C, A again)", async () => {
      const userId = await makeUser("switch");
      const a = await add(userId, { label: "Home" }, pin(30.0444, 31.2357, "Home, Cairo", "home-place"), true);
      const b = await add(userId, { label: "Work", address: "77 Work Road", city: "Giza", postalCode: "12311", phone: "+201111111111" }, pin(30.0131, 31.2089, "Work, Giza", "work-place"));
      const c = await add(userId, { label: "No pin", address: "5 Garden Street", city: "Alexandria", postalCode: "21500", phone: "+201222222222" });
      const state = await book.getCheckoutAddressState(userId);
      assert.equal(state.initialSelectedAddressId, a.id, "the default is preselected");
      const byId = new Map(state.addresses.map((view) => [view.id, view]));

      const expectations = [
        { choice: a, lat: 30.0444, place: "home-place" },
        { choice: b, lat: 30.0131, place: "work-place" },
        { choice: c, lat: undefined, place: undefined },
        { choice: a, lat: 30.0444, place: "home-place" },
      ];
      for (const { choice, lat, place: placeId } of expectations) {
        await cartFor(userId);
        const result = await place(userId, submissionFor(byId.get(choice.id)!));
        assert.ok(result.orderId, choice.label ?? "");
        const snap = await snapshot(result.orderId!);
        assert.equal(snap.address, choice.address);
        assert.equal(snap.latitude, lat, `${choice.label}: pin`);
        assert.equal(snap.placeId, placeId, `${choice.label}: place`);
        assert.equal("latitude" in snap, lat !== undefined, `${choice.label}: no pin means no coordinates at all`);
      }
      assert.equal((await rows(userId)).length, 3, "using saved addresses created no duplicate");
    });

    it("editing a pinned address's street while its pin is withheld (the form's 4B rule) yields an order without a pin and leaves the saved pin alone", async () => {
      const userId = await makeUser("edit-pin");
      const home = await add(userId, { label: "Home" }, pin(30.0444, 31.2357, "Home, Cairo", "home-place"), true);
      await cartFor(userId);
      const before = await rows(userId);
      const view = (await book.getCheckoutAddressState(userId)).addresses.find((entry) => entry.id === home.id)!;
      // The form withholds a pin whose street/city changed: the submission carries the edited text and no coordinates.
      const result = await place(userId, { ...withPhone(saved.addressViewValues(view)), address: "12 Tahrir St, entrance B", savedAddressId: home.id });
      const snap = await snapshot(result.orderId!);
      assert.equal(snap.address, "12 Tahrir St, entrance B");
      assert.equal("latitude" in snap, false);
      assert.deepEqual(await rows(userId), before, "the saved address and its pin are untouched");
    });

    it("explicit save of an edited pinned address stores only the pin that was submitted with it, as a new non-default row", async () => {
      const userId = await makeUser("save-pin");
      const home = await add(userId, { label: "Home" }, pin(30.0444, 31.2357, "Home, Cairo", "home-place"), true);
      await cartFor(userId);
      const result = await place(userId, {
        savedAddressId: home.id, address: "88 Branch Road", city: "Giza", postalCode: "12311", saveAddress: "true",
        latitude: "30.0131", longitude: "31.2089", placeId: "branch-place",
      });
      assert.equal(result.addressSave, "saved");
      const all = await rows(userId);
      const added = all.find((row) => row.address === "88 Branch Road")!;
      assert.equal(added.placeId, "branch-place");
      assert.equal(added.isDefault, false);
      assert.equal(all.find((row) => row.id === home.id)!.placeId, "home-place");
      assert.equal(all.filter((row) => row.isDefault).length, 1);
    });
  });

  /* ===================================================================== historical snapshots */
  describe("historical order snapshots", () => {
    it("never change when the saved address is later edited, re-pinned, made non-default or deleted", async () => {
      const userId = await makeUser("history");
      const home = await add(userId, { label: "Home" }, pin(30.0444, 31.2357, "Home, Cairo", "home-place"), true);
      const other = await add(userId, { label: "Other", address: "9 Other Street" });
      await cartFor(userId);
      const view = (await book.getCheckoutAddressState(userId)).addresses.find((entry) => entry.id === home.id)!;
      const result = await place(userId, { ...submissionFor(view), deliveryNotes: "Floor 3, apt 5" });
      const before = JSON.stringify(await snapshot(result.orderId!));

      await book.updateAddress(userId, home.id, input({ address: "100 Renamed Street" }), absent);
      await book.setDefaultAddress(userId, other.id);
      assert.equal(JSON.stringify(await snapshot(result.orderId!)), before, "after an edit and a default change");
      await book.deleteAddress(userId, home.id);
      await book.deleteAddress(userId, other.id);
      assert.equal(JSON.stringify(await snapshot(result.orderId!)), before, "after every address was deleted");
      assert.equal((await rows(userId)).length, 0);
    });

    it("an order stored by an earlier phase (no notes, no pin, no label) still reads and renders", async () => {
      const userId = await makeUser("old-order");
      await cartFor(userId);
      const result = await place(userId, {});
      await prisma.order.update({ where: { id: result.orderId! }, data: { shippingAddress: { fullName: "Old Customer", address: "1 Old Street", city: "Cairo", postalCode: "11511", country: "Egypt" } } });
      const { shippingAddressSchema } = await import("../../lib/validators");
      const parsed = shippingAddressSchema.safeParse(await snapshot(result.orderId!));
      assert.equal(parsed.success, true);
      assert.equal(parsed.success && parsed.data.deliveryNotes, undefined);
    });
  });

  /* ===================================================================== ownership on every operation */
  describe("address ownership holds on every server operation", () => {
    it("another customer's address id is not found by any read, update, delete, default change or checkout use, and nothing changes", async () => {
      const owner = await makeUser("own-owner");
      const stranger = await makeUser("own-stranger");
      const secret = await add(owner, { label: "Secret", address: "1 Private Lane" }, pin(30.0444, 31.2357, "Private", "private-place"), true);
      await add(stranger, { address: "2 Stranger Street" });
      await cartFor(stranger);
      const ownerBefore = await rows(owner);
      const strangerBefore = await rows(stranger);

      assert.equal(await book.getAddress(stranger, secret.id), null);
      for (const run of [
        () => book.updateAddress(stranger, secret.id, input({ address: "Hijacked 1" }), absent),
        () => book.deleteAddress(stranger, secret.id),
        () => book.setDefaultAddress(stranger, secret.id),
      ]) await assert.rejects(run, (error: { code?: string }) => error.code === "NOT_FOUND");
      const state = await book.getCheckoutAddressState(stranger);
      assert.equal(JSON.stringify(state).includes("Private"), false);
      assert.equal(state.addresses.length, 1);
      const refused = await place(stranger, { savedAddressId: secret.id, saveAddress: "true" });
      assert.equal(refused.state?.error, "We couldn't find that address.");
      assert.equal(await prisma.order.count({ where: { userId: stranger } }), 0);
      assert.deepEqual(await rows(owner), ownerBefore, "the owner's addresses are exactly as they were");
      assert.deepEqual(await rows(stranger), strangerBefore);
    });
  });

  /* ===================================================================== limit and default */
  describe("limit and default rules across save, switch and delete", () => {
    it("a full book refuses a save, a delete frees a slot, the default is never moved by saving, and exactly one default always remains", async () => {
      const userId = await makeUser("limit");
      for (let i = 0; i < 10; i++) await add(userId, { address: `${i + 1} Full Street` });
      const defaultId = (await rows(userId)).find((row) => row.isDefault)!.id;

      await cartFor(userId);
      const full = await place(userId, { address: "11 Eleventh Street", saveAddress: "true" });
      assert.equal(full.addressSave, "limit");
      assert.equal((await rows(userId)).length, 10);

      await book.deleteAddress(userId, (await rows(userId)).find((row) => !row.isDefault)!.id);
      await cartFor(userId);
      const freed = await place(userId, { address: "11 Eleventh Street", saveAddress: "true" });
      assert.equal(freed.addressSave, "saved");
      const all = await rows(userId);
      assert.equal(all.length, 10);
      assert.equal(all.filter((row) => row.isDefault).length, 1);
      assert.equal(all.find((row) => row.isDefault)!.id, defaultId, "saving never changed the default");

      // Deleting the default still heals to exactly one default.
      await book.deleteAddress(userId, defaultId);
      assert.equal((await rows(userId)).filter((row) => row.isDefault).length, 1);
    });
  });

  /* ===================================================================== delivery notes integration */
  describe("delivery notes", () => {
    it("do not affect totals, shipping, stock, payment or the admin notification, and exist in the order snapshot only", async () => {
      const userId = await makeUser("notes");
      const secret = "GATE-CODE-4455-PRIVATE";
      const plain = await cartFor(userId);
      const withoutNotes = await place(userId, {});
      const withVariant = await cartFor(userId);
      const withNotes = await place(userId, { deliveryNotes: `${secret}\nالدور الثالث، شقة ٥` });
      const a = await prisma.order.findUniqueOrThrow({ where: { id: withoutNotes.orderId! }, include: { payments: true, items: true } });
      const b = await prisma.order.findUniqueOrThrow({ where: { id: withNotes.orderId! }, include: { payments: true, items: true } });

      for (const key of ["subtotal", "discountPrice", "shippingPrice", "taxPrice", "totalPrice"] as const) assert.equal(String(a[key]), String(b[key]), key);
      assert.equal(a.status, b.status);
      assert.equal(a.payments[0].amount.toString(), b.payments[0].amount.toString());
      assert.equal(a.payments[0].status, b.payments[0].status);
      assert.equal((await prisma.productVariant.findUniqueOrThrow({ where: { id: plain.variantId } })).stock, 4);
      assert.equal((await prisma.productVariant.findUniqueOrThrow({ where: { id: withVariant.variantId } })).stock, 4);

      // The notes are in the snapshot and in no other place the customer's data lives.
      assert.equal(((b.shippingAddress as Record<string, unknown>).deliveryNotes as string).startsWith(secret), true);
      const everywhereElse = JSON.stringify({
        addresses: await rows(userId),
        user: await prisma.user.findUniqueOrThrow({ where: { id: userId } }),
        payments: b.payments,
        items: b.items,
        events: await prisma.paymentEvent.findMany({ where: { payment: { orderId: b.id } } }),
        notifications: await prisma.notification.findMany({ where: { orderId: b.id } }),
        order: { ...b, shippingAddress: undefined, payments: undefined, items: undefined },
      });
      assert.equal(everywhereElse.includes(secret), false);
      assert.equal(everywhereElse.includes("الدور"), false);
    });
  });
});
