// Phase 4E integration coverage: multi-address checkout, explicit save, delivery notes.
//
// WHAT IS REAL: Prisma, PostgreSQL (real transactions, row locks, the partial unique index, constraints,
// genuinely parallel connections), the address data layer, and the REAL `placeOrderAction` (validation,
// ownership check, order transaction, idempotency, stock, payment rows, the optional address save).
// WHAT IS SIMULATED: only the framework boundary: `server-only`, `next/cache` (records revalidated paths) and
// `@/auth` (the test chooses who is "signed in" per call). Nothing here proves browser behavior.
// Skipped (not failed) when TEST_DATABASE_URL is unset. The database must already have every migration applied.
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { after, before, describe, it } from "node:test";

const databaseUrl = process.env.TEST_DATABASE_URL;

type PrismaClientT = InstanceType<typeof import("../../lib/generated/prisma/client").PrismaClient>;
type BookModule = typeof import("../../lib/addresses/address-book");
type OrderActions = typeof import("../../lib/actions/order.actions");
type ValidatorsModule = typeof import("../../lib/validators");
type AddressInput = Parameters<BookModule["createAddress"]>[1];

const sessionUser = new AsyncLocalStorage<string | null>();
const revalidated: string[] = [];

const FOREIGN_ID_MESSAGE = "We couldn't find that address.";

describe("Phase 4E checkout addresses (real database)", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, () => {
  let prisma: PrismaClientT;
  let pool: { end(): Promise<void> };
  let book: BookModule;
  let orderActions: OrderActions;
  let validators: ValidatorsModule;

  const suffix = randomUUID().slice(0, 8);
  let counter = 0;
  const created = { users: [] as string[], orders: [] as string[], products: [] as string[], variants: [] as string[], categories: [] as string[] };

  before(async () => {
    process.env.DATABASE_URL = databaseUrl;
    const req = createRequire(__filename);
    const stub = (id: string, exports: unknown) => {
      const file = id.startsWith(".") || path.isAbsolute(id) ? id : req.resolve(id);
      req.cache[file] = { id: file, filename: file, loaded: true, exports } as never;
    };
    stub("server-only", {});
    stub("next/cache", {
      revalidatePath: (p: string) => { revalidated.push(p); },
      updateTag() {}, revalidateTag() {}, unstable_cache: (fn: unknown) => fn, cacheTag() {}, cacheLife() {},
    });
    stub(path.resolve(__dirname, "../../auth.ts"), {
      auth: async () => { const id = sessionUser.getStore(); return id ? { user: { id } } : null; },
    });
    const [{ Pool }, { PrismaPg }, { PrismaClient }, bookModule, orderModule, validatorsModule] = await Promise.all([
      import("pg"), import("@prisma/adapter-pg"), import("../../lib/generated/prisma/client"),
      import("../../lib/addresses/address-book"), import("../../lib/actions/order.actions"), import("../../lib/validators"),
    ]);
    const p = new Pool({ connectionString: databaseUrl, max: 10 });
    pool = p;
    prisma = new PrismaClient({ adapter: new PrismaPg(p) });
    book = bookModule; orderActions = orderModule; validators = validatorsModule;
    created.categories.push((await prisma.category.create({ data: { name: `Ckout ${suffix}`, slug: `ckout-${suffix}`, status: "ACTIVE" } })).id);
  });

  after(async () => {
    await prisma.paymentEvent.deleteMany({ where: { payment: { orderId: { in: created.orders } } } });
    await prisma.payment.deleteMany({ where: { orderId: { in: created.orders } } });
    await prisma.order.deleteMany({ where: { id: { in: created.orders } } });
    await prisma.inventoryTransaction.deleteMany({ where: { variantId: { in: created.variants } } });
    await prisma.cart.deleteMany({ where: { userId: { in: created.users } } });
    await prisma.productVariant.deleteMany({ where: { id: { in: created.variants } } });
    await prisma.product.deleteMany({ where: { id: { in: created.products } } });
    await prisma.category.deleteMany({ where: { id: { in: created.categories } } });
    await prisma.notification.deleteMany({ where: { userId: { in: created.users } } });
    await prisma.user.deleteMany({ where: { id: { in: created.users } } }); // addresses cascade
    await prisma.$disconnect();
    await pool.end();
  });

  /* ------------------------------ helpers ------------------------------ */

  async function makeUser(label: string, address?: unknown) {
    const n = ++counter;
    const user = await prisma.user.create({
      data: { email: `ckout-${label}-${suffix}-${n}@example.com`, name: `Ckout ${label} ${n}`, role: "USER", ...(address !== undefined ? { address: address as never } : {}) },
    });
    created.users.push(user.id);
    return user.id;
  }

  const input = (over: Partial<AddressInput> = {}): AddressInput => ({
    fullName: "Nora Ali", address: "12 Tahrir St", city: "Cairo", postalCode: "11511", country: "Egypt", ...over,
  });
  const absent = { state: "absent" } as const;
  const pinned = (latitude: number, longitude: number, formattedAddress?: string, placeId?: string) =>
    ({ state: "valid", location: { latitude, longitude, ...(formattedAddress ? { formattedAddress } : {}), ...(placeId ? { placeId } : {}) } }) as const;
  const add = (userId: string, over: Partial<AddressInput> = {}, options: { fields?: Parameters<BookModule["createAddress"]>[2]["fields"]; makeDefault?: boolean } = {}) =>
    book.createAddress(userId, input(over), { fields: options.fields ?? absent, makeDefault: options.makeDefault ?? false });

  const rows = (userId: string) => prisma.address.findMany({ where: { userId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  const orderCount = (userId: string) => prisma.order.count({ where: { userId } });

  async function cartFor(userId: string, stock = 5) {
    const n = ++counter;
    const product = await prisma.product.create({ data: { name: `Ckout Product ${suffix}-${n}`, slug: `ckout-product-${suffix}-${n}`, description: "Ckout test", shortDescription: "Ckout test", brand: "Nexora", price: "100.00", categoryId: created.categories[0], status: "ACTIVE" } });
    created.products.push(product.id);
    const variant = await prisma.productVariant.create({ data: { productId: product.id, sku: `CKOUT-${suffix}-${n}`, name: "Default", price: "100.00", stock, status: "ACTIVE", isDefault: true } });
    created.variants.push(variant.id);
    const items = [{ productId: product.id, variantId: variant.id, sku: variant.sku, variantName: variant.name, name: product.name, slug: product.slug, image: "/test.jpg", price: variant.price.toString(), quantity: 1 }];
    // A customer has one cart row for life; checkout empties it, so a later order refills the same row.
    const existing = await prisma.cart.findFirst({ where: { userId } });
    if (existing) await prisma.cart.update({ where: { id: existing.id }, data: { items } });
    else {
      await prisma.cart.create({
        data: { userId, sessionCartId: `ckout-session-${suffix}-${++counter}`, itemsPrice: "0.00", totalPrice: "0.00", shippingPrice: "0.00", taxPrice: "0.00", discountPrice: "0.00", currency: "EGP", items },
      });
    }
    return { variantId: variant.id };
  }

  const FORM = { fullName: "Nora Ali", address: "12 Tahrir St", city: "Cairo", postalCode: "11511", country: "Egypt", phone: "+201001234567" };

  type Placed = { orderId?: string; addressSave?: string; state?: Awaited<ReturnType<OrderActions["placeOrderAction"]>> };
  /** Runs the REAL placeOrderAction as `userId`; resolves a redirect into the order id and the save outcome. */
  async function place(userId: string, fields: Record<string, string>): Promise<Placed> {
    const form = new FormData();
    for (const [k, v] of Object.entries({ paymentMethod: "COD", shippingMethod: "STANDARD", checkoutKey: randomUUID(), ...FORM, ...fields })) form.set(k, v);
    try {
      const state = await sessionUser.run(userId, () => orderActions.placeOrderAction({}, form));
      return { state };
    } catch (error) {
      const digest = (error as { digest?: string }).digest ?? "";
      const match = /^NEXT_REDIRECT;[^;]*;\/order\/([0-9a-f-]{36})(?:\?addressSave=(\w+))?;/.exec(digest);
      if (!match) throw error;
      created.orders.push(match[1]);
      return { orderId: match[1], addressSave: match[2] };
    }
  }

  const snapshotOf = async (orderId: string) => (await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).shippingAddress as Record<string, unknown>;

  /* ===================================================================== A. what checkout starts from */
  describe("A. the checkout page's address state", () => {
    it("lists only the customer's own addresses, default first, with the default preselected and its pin", async () => {
      const userId = await makeUser("a-list");
      const other = await makeUser("a-other");
      await add(other, { address: "999 Someone Else Road" });
      const first = await add(userId, { label: "Home" }, { fields: pinned(30.0444, 31.2357, "Home, Cairo", "home-place") });
      const work = await add(userId, { label: "Work", address: "77 Work Road", city: "Giza", postalCode: "12311" });
      await add(userId, { label: "Parents", address: "5 Garden Street", city: "Alexandria", postalCode: "21500" });
      await book.setDefaultAddress(userId, work.id);

      const state = await book.getCheckoutAddressState(userId);
      assert.equal(state.addresses.length, 3);
      assert.equal(state.addresses[0].id, work.id, "default first");
      assert.equal(state.initialSelectedAddressId, work.id);
      assert.equal(state.prefill?.address, "77 Work Road");
      assert.equal(state.addresses.some((a) => a.address.includes("Someone Else")), false, "never another customer's address");
      const home = state.addresses.find((a) => a.id === first.id)!;
      assert.deepEqual(home.location, { latitude: 30.0444, longitude: 31.2357, formattedAddress: "Home, Cairo", placeId: "home-place" });
      assert.equal("userId" in home, false, "the view sent to the browser carries no user id");
    });

    it("with NO address rows, a valid legacy address pre-fills and nothing is selected; an invalid one yields no pre-fill", async () => {
      const legacy = { fullName: "Legacy Person", address: "1 Legacy Street", city: "Cairo", postalCode: "11511", country: "Egypt", phone: "+201001234567" };
      const userId = await makeUser("a-legacy", legacy);
      const state = await book.getCheckoutAddressState(userId);
      assert.deepEqual(state.addresses, []);
      assert.equal(state.initialSelectedAddressId, null);
      assert.equal(state.prefill?.address, "1 Legacy Street");

      const broken = await makeUser("a-legacy-bad", { fullName: "x" });
      const brokenState = await book.getCheckoutAddressState(broken);
      assert.equal(brokenState.prefill, undefined);
    });

    it("with address rows, stale legacy data is NEVER used, not even to fill gaps", async () => {
      const legacy = { fullName: "Stale Legacy", address: "1 Stale Street", city: "Luxor", postalCode: "85511", country: "Egypt" };
      const userId = await makeUser("a-stale", legacy);
      await add(userId, { label: "Current", address: "42 Current Road" });
      const state = await book.getCheckoutAddressState(userId);
      assert.equal(state.prefill?.address, "42 Current Road");
      assert.equal(state.prefill?.city, "Cairo");
      assert.equal(JSON.stringify(state).includes("Stale"), false);
      assert.equal((await book.getSavedAddress(userId))?.address, "42 Current Road");
    });

    it("a customer who deleted every address does not get the deleted legacy copy back", async () => {
      const legacy = { fullName: "Legacy Person", address: "1 Legacy Street", city: "Cairo", postalCode: "11511", country: "Egypt" };
      const userId = await makeUser("a-deleted", legacy);
      const only = await add(userId);
      await book.deleteAddress(userId, only.id);
      const state = await book.getCheckoutAddressState(userId);
      assert.deepEqual(state.addresses, []);
      assert.equal(state.prefill, undefined);
    });
  });

  /* ===================================================================== B. ownership */
  describe("B. a submitted saved-address id is verified against the signed-in customer", () => {
    it("a foreign id is rejected with the generic message: no order, cart intact, stock intact, victim's data untouched", async () => {
      const attacker = await makeUser("b-attacker");
      const victim = await makeUser("b-victim");
      const victimAddress = await add(victim, { label: "Secret", address: "1 Private Lane" });
      const { variantId } = await cartFor(attacker);
      const victimBefore = await rows(victim);

      const result = await place(attacker, { savedAddressId: victimAddress.id });

      assert.equal(result.orderId, undefined);
      assert.equal(result.state?.error, FOREIGN_ID_MESSAGE);
      assert.equal(await orderCount(attacker), 0);
      assert.equal((await prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } })).stock, 5, "stock untouched");
      assert.equal(((await prisma.cart.findFirstOrThrow({ where: { userId: attacker } })).items as unknown[]).length, 1, "cart not cleared");
      assert.deepEqual(await rows(victim), victimBefore);
      assert.equal(JSON.stringify(result.state).includes("Private"), false, "nothing about the victim's address leaks");
      // The echoed values are only the attacker's own submitted text.
      assert.equal(result.state?.values?.address, "12 Tahrir St");
    });

    it("a malformed id, a random well-formed id and a foreign id are indistinguishable to the caller", async () => {
      const user = await makeUser("b-same");
      const victim = await makeUser("b-same-victim");
      const victimAddress = await add(victim);
      await cartFor(user);
      const states = [];
      for (const savedAddressId of ["not-a-uuid", randomUUID(), victimAddress.id, "'; DROP TABLE \"Address\"; --"]) {
        states.push((await place(user, { savedAddressId })).state);
      }
      for (const state of states) {
        assert.equal(state?.error, FOREIGN_ID_MESSAGE);
        assert.equal(state?.fieldErrors, undefined);
      }
      assert.equal(await orderCount(user), 0);
    });

    it("the signed-in user id is the only identity: a userId field in the form changes nothing", async () => {
      const real = await makeUser("b-real");
      const other = await makeUser("b-claimed");
      const otherAddress = await add(other, { address: "1 Claimed Road" });
      await cartFor(real);
      const result = await place(real, { savedAddressId: otherAddress.id, userId: other });
      assert.equal(result.state?.error, FOREIGN_ID_MESSAGE);
      assert.equal(await orderCount(other), 0);
    });

    it("with no sign-in, nothing happens at all", async () => {
      const form = new FormData();
      for (const [k, v] of Object.entries({ paymentMethod: "COD", shippingMethod: "STANDARD", checkoutKey: randomUUID(), ...FORM })) form.set(k, v);
      const state = await sessionUser.run(null, () => orderActions.placeOrderAction({}, form));
      assert.match(state.error ?? "", /sign in/i);
    });

    it("the customer's OWN saved id is accepted", async () => {
      const userId = await makeUser("b-own");
      const mine = await add(userId, { label: "Mine" });
      await cartFor(userId);
      const result = await place(userId, { savedAddressId: mine.id });
      assert.ok(result.orderId, "order placed");
    });

    it("getAddress itself returns null for another customer's id and the row for the owner's", async () => {
      const owner = await makeUser("b-get-owner");
      const stranger = await makeUser("b-get-stranger");
      const mine = await add(owner);
      assert.equal((await book.getAddress(owner, mine.id))?.id, mine.id);
      assert.equal(await book.getAddress(stranger, mine.id), null);
    });
  });

  /* ===================================================================== C. editing without saving */
  describe("C. using or editing an address for one order never changes the address book", () => {
    it("selecting a saved address and ordering with it leaves every row byte-identical (no duplicate, no re-timestamp)", async () => {
      const userId = await makeUser("c-use");
      const home = await add(userId, { label: "Home" }, { fields: pinned(30.0444, 31.2357, "Home, Cairo", "home-place") });
      await add(userId, { label: "Work", address: "77 Work Road" });
      await cartFor(userId);
      const before = await rows(userId);
      const result = await place(userId, { savedAddressId: home.id });
      assert.ok(result.orderId);
      assert.equal(result.addressSave, undefined, "no save was requested, so no outcome");
      assert.deepEqual(await rows(userId), before);
    });

    it("editing the selected address and ordering WITHOUT opting in keeps the saved row exactly as it was", async () => {
      const userId = await makeUser("c-edit");
      const home = await add(userId, { label: "Home" }, { fields: pinned(30.0444, 31.2357, "Home, Cairo", "home-place") });
      await cartFor(userId);
      const before = await rows(userId);
      const result = await place(userId, { savedAddressId: home.id, address: "99 Edited Street, apt 4", phone: "+201556667778" });
      assert.ok(result.orderId);
      assert.deepEqual(await rows(userId), before, "the saved address, its pin and its phone are unchanged");
      const snapshot = await snapshotOf(result.orderId!);
      assert.equal(snapshot.address, "99 Edited Street, apt 4", "the order carries the edited address the customer submitted");
      assert.equal(snapshot.phone, "+201556667778");
    });

    it("only the literal value saveAddress=true opts in (other values, including 'on', 'false', '1', never save)", async () => {
      const userId = await makeUser("c-literal");
      await add(userId);
      for (const value of ["on", "false", "1", "TRUE", "yes", ""]) {
        await cartFor(userId);
        const result = await place(userId, { address: `${100 + value.length} Literal Street`, saveAddress: value });
        assert.ok(result.orderId);
        assert.equal(result.addressSave, undefined, `saveAddress=${JSON.stringify(value)}`);
      }
      assert.equal((await rows(userId)).length, 1);
    });

    it("a customer with no opt-in and no saved addresses ends with no saved addresses (legacy copy untouched too)", async () => {
      const legacy = { fullName: "Legacy Person", address: "1 Legacy Street", city: "Cairo", postalCode: "11511", country: "Egypt" };
      const userId = await makeUser("c-none", legacy);
      await cartFor(userId);
      await place(userId, {});
      assert.equal((await rows(userId)).length, 0);
      assert.deepEqual((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).address, legacy);
    });
  });

  /* ===================================================================== D. explicit save */
  describe("D. explicit save to the address book", () => {
    it("opting in with an edited address creates ONE new address; the original, the default and the order snapshot are unaffected", async () => {
      const userId = await makeUser("d-new");
      const home = await add(userId, { label: "Home" }, { fields: pinned(30.0444, 31.2357, "Home, Cairo", "home-place") });
      await cartFor(userId);
      const before = await rows(userId);

      const result = await place(userId, {
        savedAddressId: home.id, address: "99 Edited Street", city: "Giza", postalCode: "12311", saveAddress: "true",
        latitude: "30.0131", longitude: "31.2089", formattedAddress: "99 Edited Street, Giza", placeId: "edited-place",
      });

      assert.ok(result.orderId);
      assert.equal(result.addressSave, "saved");
      const after = await rows(userId);
      assert.equal(after.length, 2);
      assert.deepEqual(after[0], before[0], "the original row is untouched, pin included");
      const added = after[1];
      assert.equal(added.address, "99 Edited Street");
      assert.equal(added.isDefault, false, "using a different address never changes the default");
      assert.equal(added.latitude, 30.0131);
      assert.equal(added.placeId, "edited-place");
      assert.equal(added.label, null);
      assert.equal(after.filter((row) => row.isDefault).length, 1);
      assert.equal(after.find((row) => row.isDefault)!.id, home.id);
      const snapshot = await snapshotOf(result.orderId!);
      assert.equal(snapshot.address, "99 Edited Street");
      assert.equal(snapshot.latitude, 30.0131);
      assert.ok(revalidated.includes("/account/addresses"), "the address book pages are revalidated after a save");
    });

    it("the first address a customer saves becomes their default (the existing first-address rule), including for a legacy-only customer", async () => {
      const legacy = { fullName: "Legacy Person", address: "1 Legacy Street", city: "Cairo", postalCode: "11511", country: "Egypt" };
      const userId = await makeUser("d-first", legacy);
      await cartFor(userId);
      const result = await place(userId, { saveAddress: "true" });
      assert.equal(result.addressSave, "saved");
      const saved = await rows(userId);
      assert.equal(saved.length, 1);
      assert.equal(saved[0].isDefault, true);
      assert.deepEqual((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).address, legacy, "the legacy column is not written");
    });

    it("saving an address that is already in the book (any casing/spacing, even a different phone) adds nothing", async () => {
      const userId = await makeUser("d-dup");
      const home = await add(userId, { label: "Home" });
      await add(userId, { label: "Work", address: "77 Work Road" });
      const before = await rows(userId);
      for (const variant of [
        { savedAddressId: home.id } as Record<string, string>,                                           // unmodified selected address
        { address: "  12   TAHRIR st ", city: "cairo" },                        // same address typed differently, no id
        { phone: "+201999888777" },                                            // same place, different phone
        { address: "77 work road" },                                           // the OTHER saved address
      ]) {
        await cartFor(userId);
        const result = await place(userId, { ...variant, saveAddress: "true" });
        assert.ok(result.orderId);
        assert.equal(result.addressSave, "exists", JSON.stringify(variant));
      }
      assert.deepEqual(await rows(userId), before, "no duplicate row, no change to the existing rows");
    });

    it("the 10-address limit holds: the order still succeeds, nothing is saved, and the outcome says why", async () => {
      const userId = await makeUser("d-limit");
      for (let i = 0; i < 10; i++) await add(userId, { address: `${i + 1} Limit Street` });
      await cartFor(userId);
      const before = await rows(userId);
      const result = await place(userId, { address: "11 Eleventh Street", saveAddress: "true", deliveryNotes: "Floor 2" });
      assert.ok(result.orderId, "the order is placed regardless");
      assert.equal(result.addressSave, "limit");
      assert.deepEqual(await rows(userId), before);
      const snapshot = await snapshotOf(result.orderId!);
      assert.equal(snapshot.address, "11 Eleventh Street");
      assert.equal(snapshot.deliveryNotes, "Floor 2");
    });

    it("an address that is already saved reports 'exists' even at the limit (duplicate check runs before the limit)", async () => {
      const userId = await makeUser("d-limit-dup");
      for (let i = 0; i < 10; i++) await add(userId, { address: `${i + 1} Limit Street` });
      await cartFor(userId);
      const result = await place(userId, { address: "3 Limit Street", saveAddress: "true" });
      assert.equal(result.addressSave, "exists");
    });

    it("a failure of the save cannot change the order: simulated with a failing database write after the order commits", async () => {
      const userId = await makeUser("d-fail");
      await add(userId);
      await cartFor(userId);
      // The save is a separate step after the order commits; make the Address table reject exactly this write.
      await prisma.$executeRawUnsafe(`ALTER TABLE "Address" ADD CONSTRAINT "tmp_block_${suffix}" CHECK ("address" <> 'TRIGGER SAVE FAILURE') NOT VALID`);
      try {
        const result = await place(userId, { address: "TRIGGER SAVE FAILURE", saveAddress: "true" });
        assert.ok(result.orderId, "the order was still placed");
        assert.equal(result.addressSave, "failed");
        assert.equal((await rows(userId)).length, 1);
        assert.equal((await snapshotOf(result.orderId!)).address, "TRIGGER SAVE FAILURE", "the snapshot is exactly what was submitted");
        assert.equal(await prisma.order.count({ where: { id: result.orderId } }), 1);
      } finally {
        await prisma.$executeRawUnsafe(`ALTER TABLE "Address" DROP CONSTRAINT "tmp_block_${suffix}"`);
      }
    });

    it("retrying the same checkout (same key) neither duplicates the order nor the address", async () => {
      const userId = await makeUser("d-retry");
      await add(userId);
      await cartFor(userId);
      const key = randomUUID();
      const first = await place(userId, { checkoutKey: key, address: "8 Retry Road", saveAddress: "true" });
      const second = await place(userId, { checkoutKey: key, address: "8 Retry Road", saveAddress: "true" });
      assert.equal(first.addressSave, "saved");
      assert.equal(second.orderId, first.orderId, "the same order is returned");
      assert.equal(second.addressSave, "exists", "the retry finds the address already saved");
      assert.equal(await orderCount(userId), 1);
      assert.equal((await rows(userId)).length, 2);
    });

    it("the map pin is saved only when a valid in-area pin was submitted; a bad pin is ignored, never stored", async () => {
      const userId = await makeUser("d-pin");
      await add(userId);
      await cartFor(userId);
      const bad = await place(userId, { address: "1 Bad Pin Street", saveAddress: "true", latitude: "48.85", longitude: "2.35" });
      assert.equal(bad.addressSave, "saved");
      const row = (await rows(userId)).find((r) => r.address === "1 Bad Pin Street")!;
      assert.equal(row.latitude, null);
      assert.equal(row.longitude, null);
      const snapshot = await snapshotOf(bad.orderId!);
      assert.equal("latitude" in snapshot, false, "an out-of-area pin is not in the snapshot either");
    });

    it("saving cannot leak between customers: another customer's identical address does not count as a duplicate", async () => {
      const a = await makeUser("d-iso-a");
      const b = await makeUser("d-iso-b");
      await add(a, { address: "55 Shared Street" });
      await cartFor(b);
      const result = await place(b, { address: "55 Shared Street", saveAddress: "true" });
      assert.equal(result.addressSave, "saved");
      assert.equal((await rows(a)).length, 1);
      assert.equal((await rows(b)).length, 1);
    });

    it("concurrent saves of the same new address create exactly one row; concurrent distinct saves never exceed the limit", async () => {
      const same = await makeUser("d-par-same");
      const results = await Promise.all(Array.from({ length: 8 }, () => book.saveAddressIfNew(same, input({ address: "1 Parallel Street" }), absent)));
      assert.equal(results.filter((r) => r.status === "created").length, 1);
      assert.equal(results.filter((r) => r.status === "exists").length, 7);
      assert.equal(new Set(results.map((r) => r.addressId)).size, 1);
      assert.equal((await rows(same)).length, 1);

      const near = await makeUser("d-par-limit");
      for (let i = 0; i < 8; i++) await add(near, { address: `${i + 1} Near Limit Street` });
      const settled = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => book.saveAddressIfNew(near, input({ address: `${i + 1} Race Street` }), absent)));
      const ok = settled.filter((r) => r.status === "fulfilled").length;
      const limited = settled.filter((r) => r.status === "rejected" && (r.reason as { code?: string }).code === "LIMIT_REACHED").length;
      assert.equal(ok, 2);
      assert.equal(limited, 4);
      assert.equal((await rows(near)).length, 10);
      assert.equal((await rows(near)).filter((r) => r.isDefault).length, 1);
    });

    it("saveAddressIfNew never updates an existing row: pin, phone and label of a matching saved address stay", async () => {
      const userId = await makeUser("d-noupdate");
      await add(userId, { label: "Home", phone: "+201001234567" }, { fields: pinned(30.0444, 31.2357, "Home, Cairo", "home-place") });
      const before = await rows(userId);
      const result = await book.saveAddressIfNew(userId, input({ phone: "+201555555555" }), pinned(30.9, 31.9, "Other", "other-place"));
      assert.equal(result.status, "exists");
      assert.deepEqual(await rows(userId), before);
    });
  });

  /* ===================================================================== E. delivery notes */
  describe("E. delivery notes", () => {
    it("are stored in the immutable order snapshot (trimmed, line breaks normalized, Arabic and English intact)", async () => {
      const userId = await makeUser("e-notes");
      await cartFor(userId);
      const notes = "  الدور الثالث، شقة ٥\r\nRing twice / اتصل قبل الوصول  ";
      const result = await place(userId, { deliveryNotes: notes });
      assert.ok(result.orderId);
      const snapshot = await snapshotOf(result.orderId!);
      assert.equal(snapshot.deliveryNotes, "الدور الثالث، شقة ٥\nRing twice / اتصل قبل الوصول");
      const parsed = validators.shippingAddressSchema.parse(snapshot);
      assert.equal(parsed.deliveryNotes, snapshot.deliveryNotes);
    });

    it("blank notes leave the key out of the snapshot entirely", async () => {
      const userId = await makeUser("e-blank");
      await cartFor(userId);
      const result = await place(userId, { deliveryNotes: "   \n  " });
      assert.equal("deliveryNotes" in (await snapshotOf(result.orderId!)), false);
    });

    it("exactly 300 characters are accepted; 301 are rejected with a field error and the notes come back unchanged", async () => {
      const userId = await makeUser("e-limit");
      await cartFor(userId);
      const tooLong = "ن".repeat(301);
      const rejected = await place(userId, { deliveryNotes: tooLong });
      assert.equal(rejected.orderId, undefined);
      assert.deepEqual(Object.keys(rejected.state?.fieldErrors ?? {}), ["deliveryNotes"]);
      assert.deepEqual(rejected.state?.fieldErrors?.deliveryNotes, ["Delivery notes must be 300 characters or fewer"]);
      assert.equal(rejected.state?.values?.deliveryNotes, tooLong, "the customer's text survives the failure");
      assert.equal(await orderCount(userId), 0);
      const accepted = await place(userId, { deliveryNotes: "ن".repeat(300) });
      assert.ok(accepted.orderId);
    });

    it("control and bidi-override characters are rejected server-side", async () => {
      const userId = await makeUser("e-chars");
      await cartFor(userId);
      for (const bad of ["hello\u0000world", "evil\u202Etext"]) {
        const result = await place(userId, { deliveryNotes: bad });
        assert.equal(result.orderId, undefined);
        assert.deepEqual(result.state?.fieldErrors?.deliveryNotes, ["Delivery notes contain unsupported characters"]);
      }
      assert.equal(await orderCount(userId), 0);
    });

    it("survive other checkout failures: the echo carries the notes, the order is not created, and a retry with the same key then succeeds", async () => {
      const userId = await makeUser("e-survive");
      await cartFor(userId);
      const key = randomUUID();
      const failed = await place(userId, { checkoutKey: key, deliveryNotes: "Floor 3, apt 5", phone: "abc" });
      assert.equal(failed.orderId, undefined);
      assert.ok(failed.state?.fieldErrors?.phone);
      assert.equal(failed.state?.values?.deliveryNotes, "Floor 3, apt 5");
      assert.equal(failed.state?.values?.address, "12 Tahrir St");
      const retried = await place(userId, { checkoutKey: key, deliveryNotes: "Floor 3, apt 5" });
      assert.ok(retried.orderId);
      assert.equal((await snapshotOf(retried.orderId!)).deliveryNotes, "Floor 3, apt 5");
    });

    it("are never written to the saved Address table, even when the address is saved", async () => {
      const userId = await makeUser("e-notsaved");
      await add(userId);
      await cartFor(userId);
      const result = await place(userId, { address: "31 Notes Street", deliveryNotes: "Secret gate code 98765", saveAddress: "true" });
      assert.equal(result.addressSave, "saved");
      const saved = (await rows(userId)).find((r) => r.address === "31 Notes Street")!;
      assert.equal(JSON.stringify(saved).includes("98765"), false);
      assert.equal(JSON.stringify(saved).includes("gate"), false);
      assert.equal(Object.keys(saved).some((key) => /note/i.test(key)), false);
    });

    it("each order keeps its own notes (a later order's notes never rewrite an earlier snapshot)", async () => {
      const userId = await makeUser("e-own");
      await cartFor(userId);
      const first = await place(userId, { deliveryNotes: "First order note" });
      await cartFor(userId);
      const second = await place(userId, { deliveryNotes: "Second order note" });
      assert.equal((await snapshotOf(first.orderId!)).deliveryNotes, "First order note");
      assert.equal((await snapshotOf(second.orderId!)).deliveryNotes, "Second order note");
    });

    it("a historical order whose snapshot has no notes (or no pin) still parses and displays", async () => {
      const userId = await makeUser("e-historic");
      await cartFor(userId);
      const result = await place(userId, {});
      const historic = { fullName: "Old Customer", address: "1 Old Street", city: "Cairo", postalCode: "11511", country: "Egypt", phone: "01001234567" };
      await prisma.order.update({ where: { id: result.orderId! }, data: { shippingAddress: historic } });
      const parsed = validators.shippingAddressSchema.safeParse((await prisma.order.findUniqueOrThrow({ where: { id: result.orderId! } })).shippingAddress);
      assert.equal(parsed.success, true);
      assert.equal(parsed.success && parsed.data.deliveryNotes, undefined);
    });
  });

  /* ===================================================================== F. unchanged commerce behavior */
  describe("F. idempotency, stock, payment and legacy behavior are unchanged", () => {
    it("the same checkout key twice creates one order, one payment, one stock deduction and keeps the first snapshot", async () => {
      const userId = await makeUser("f-idem");
      const { variantId } = await cartFor(userId);
      const key = randomUUID();
      const first = await place(userId, { checkoutKey: key, deliveryNotes: "first notes" });
      const second = await place(userId, { checkoutKey: key, deliveryNotes: "different notes", address: "Another Street 9" });
      assert.equal(second.orderId, first.orderId);
      assert.equal(await orderCount(userId), 1);
      assert.equal(await prisma.payment.count({ where: { orderId: first.orderId } }), 1);
      assert.equal((await prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } })).stock, 4, "stock deducted once");
      const snapshot = await snapshotOf(first.orderId!);
      assert.equal(snapshot.deliveryNotes, "first notes");
      assert.equal(snapshot.address, "12 Tahrir St", "the first snapshot is immutable");
    });

    it("totals, shipping, payment method and status come from the server exactly as before", async () => {
      const userId = await makeUser("f-money");
      await cartFor(userId);
      const result = await place(userId, { deliveryNotes: "notes do not affect money" });
      const order = await prisma.order.findUniqueOrThrow({ where: { id: result.orderId! }, include: { payments: true } });
      assert.equal(order.subtotal.toString(), "100");
      assert.equal(order.shippingPrice.toString(), "75");
      assert.equal(order.totalPrice.toString(), "175");
      assert.equal(order.status, "CONFIRMED");
      assert.equal(order.paymentMethod, "COD");
      assert.equal(order.payments.length, 1);
      assert.equal(order.payments[0].provider, "COD");
      assert.equal(order.payments[0].amount.toString(), "175");
    });

    it("a customer without any saved address and without opting in orders exactly as before (legacy fallback pre-fill only)", async () => {
      const userId = await makeUser("f-legacy", { fullName: "Legacy Person", address: "1 Legacy Street", city: "Cairo", postalCode: "11511", country: "Egypt", phone: "+201001234567" });
      const state = await book.getCheckoutAddressState(userId);
      assert.equal(state.prefill?.address, "1 Legacy Street");
      await cartFor(userId);
      const result = await place(userId, { ...(state.prefill as unknown as Record<string, string>) });
      assert.ok(result.orderId);
      assert.equal((await rows(userId)).length, 0);
    });
  });
});
