// Phase 4D integration coverage for the customer address book.
//
// WHAT IS REAL: Prisma, PostgreSQL (real transactions, row locks, partial unique index, CHECK and
// foreign-key constraints, genuinely parallel connections), the address data layer, the address and
// profile Server Actions, and the REAL `placeOrderAction`.
// WHAT IS SIMULATED: only the framework boundary: `server-only`, `next/cache` (records revalidated paths)
// and `@/auth` (the test chooses who is "signed in" per call). Nothing here proves browser behavior.
// Skipped (not failed) when TEST_DATABASE_URL is unset, like the other integration tests. The database
// must already have every migration applied, including 20261128090000_add_address_book.
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { after, before, describe, it } from "node:test";

const databaseUrl = process.env.TEST_DATABASE_URL;

type PrismaClientT = InstanceType<typeof import("../../lib/generated/prisma/client").PrismaClient>;
type BookModule = typeof import("../../lib/addresses/address-book");
type AddressActions = typeof import("../../lib/actions/address.actions");
type ProfileActions = typeof import("../../lib/actions/profile.actions");
type OrderActions = typeof import("../../lib/actions/order.actions");
type AddressInput = Parameters<BookModule["createAddress"]>[1];
type Fields = Parameters<BookModule["createAddress"]>[2]["fields"];

const sessionUser = new AsyncLocalStorage<string | null>();
const revalidated: string[] = [];

describe("address book (real database)", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, () => {
  let prisma: PrismaClientT;
  let pool: { end(): Promise<void> };
  let book: BookModule;
  let addressActions: AddressActions;
  let profileActions: ProfileActions;
  let orderActions: OrderActions;

  const suffix = randomUUID().slice(0, 8);
  let counter = 0;
  const created = { users: [] as string[], orders: [] as string[], products: [] as string[], variants: [] as string[], categories: [] as string[] };
  let categoryId = "";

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

    const [{ Pool }, { PrismaPg }, { PrismaClient }, bookModule, addressModule, profileModule, orderModule] = await Promise.all([
      import("pg"), import("@prisma/adapter-pg"), import("../../lib/generated/prisma/client"),
      import("../../lib/addresses/address-book"), import("../../lib/actions/address.actions"),
      import("../../lib/actions/profile.actions"), import("../../lib/actions/order.actions"),
    ]);
    const p = new Pool({ connectionString: databaseUrl, max: 8 });
    pool = p;
    prisma = new PrismaClient({ adapter: new PrismaPg(p) });
    book = bookModule; addressActions = addressModule; profileActions = profileModule; orderActions = orderModule;
    categoryId = (await prisma.category.create({ data: { name: `Addr ${suffix}`, slug: `addr-${suffix}`, status: "ACTIVE" } })).id;
    created.categories.push(categoryId);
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

  async function makeUser(label = "u", address?: unknown) {
    const n = ++counter;
    const user = await prisma.user.create({
      data: { email: `addr-${label}-${suffix}-${n}@example.com`, name: `Addr ${label} ${n}`, role: "USER", ...(address !== undefined ? { address: address as never } : {}) },
    });
    created.users.push(user.id);
    return user.id;
  }

  const input = (over: Partial<AddressInput> = {}): AddressInput => ({
    fullName: "Nora Ali", address: "12 Tahrir St", city: "Cairo", postalCode: "11511", country: "Egypt", ...over,
  });
  const absent: Fields = { state: "absent" };
  const pin = (latitude: number, longitude: number, formattedAddress?: string, placeId?: string): Fields => ({
    state: "valid", location: { latitude, longitude, ...(formattedAddress ? { formattedAddress } : {}), ...(placeId ? { placeId } : {}) },
  });
  const add = (userId: string, over: Partial<AddressInput> = {}, options: { fields?: Fields; makeDefault?: boolean } = {}) =>
    book.createAddress(userId, input(over), { fields: options.fields ?? absent, makeDefault: options.makeDefault ?? false });

  const rows = (userId: string) => prisma.address.findMany({ where: { userId }, orderBy: { createdAt: "asc" } });
  const defaults = async (userId: string) => (await rows(userId)).filter((row) => row.isDefault);
  const setUpdatedAt = (id: string, iso: string) => prisma.$executeRaw`UPDATE "Address" SET "updatedAt" = ${new Date(iso)} WHERE "id" = ${id}::uuid`;
  const code = async (promise: Promise<unknown>) => {
    try { await promise; } catch (error) { return (error as { code?: string }).code; }
    return "no error";
  };

  function formOf(values: Record<string, string>) {
    const data = new FormData();
    for (const [key, value] of Object.entries(values)) data.set(key, value);
    return data;
  }
  const validForm = (over: Record<string, string> = {}) =>
    formOf({ label: "", fullName: "Nora Ali", address: "12 Tahrir St", city: "Cairo", postalCode: "11511", country: "Egypt", phone: "", ...over });
  const as = <T,>(userId: string | null, fn: () => Promise<T>) => sessionUser.run(userId, fn);

  /* ===================================================================== A. CRUD and defaults */
  describe("A. create, list, update, delete and default rules", () => {
    it("the FIRST address becomes the default automatically", async () => {
      const userId = await makeUser("first");
      const first = await add(userId);
      assert.equal(first.isDefault, true);
      assert.equal((await defaults(userId)).length, 1);
    });

    it("later addresses are not default; makeDefault moves the default and leaves exactly one", async () => {
      const userId = await makeUser("second");
      const a = await add(userId, { label: "Home address" });
      const b = await add(userId, { label: "Work address" });
      assert.equal(b.isDefault, false);
      assert.equal((await defaults(userId))[0].id, a.id);
      const c = await add(userId, { label: "Other address" }, { makeDefault: true });
      assert.equal(c.isDefault, true);
      const now = await defaults(userId);
      assert.deepEqual(now.map((row) => row.id), [c.id]);
      assert.equal((await rows(userId)).length, 3);
    });

    it("lists only the owner's addresses, default first, and never another customer's", async () => {
      const owner = await makeUser("owner");
      const other = await makeUser("other");
      const a = await add(owner, { label: "A" });
      const b = await add(owner, { label: "B" });
      await add(other, { label: "NOT YOURS" });
      await book.setDefaultAddress(owner, b.id);
      const list = await book.listAddresses(owner);
      assert.deepEqual(list.map((view) => view.id), [b.id, a.id]);
      assert.equal(list[0].isDefault, true);
      assert.ok(list.every((view) => view.label !== "NOT YOURS"));
      assert.equal(JSON.stringify(list).includes(other), false, "no foreign user id leaks into the browser view");
      assert.equal("userId" in list[0], false);
    });

    it("updates an owned address in place without changing which one is the default", async () => {
      const userId = await makeUser("update");
      const a = await add(userId, { label: "Home address" });
      const b = await add(userId);
      const updated = await book.updateAddress(userId, b.id, input({ address: "99 New Street", label: "Work address", phone: "+201001234567" }), absent);
      assert.equal(updated.address, "99 New Street");
      assert.equal(updated.label, "Work address");
      assert.equal(updated.phone, "+201001234567");
      assert.equal(updated.isDefault, false, "update never changes the default");
      assert.deepEqual((await defaults(userId)).map((row) => row.id), [a.id]);
      const cleared = await book.updateAddress(userId, b.id, input({ address: "99 New Street" }), absent);
      assert.equal(cleared.label, null);
      assert.equal(cleared.phone, null);
    });

    it("REJECTS updating another customer's address and leaves it exactly as it was", async () => {
      const victim = await makeUser("victim");
      const attacker = await makeUser("attacker");
      const target = await add(victim, { label: "Victim home" }, { fields: pin(30.0444, 31.2357, "Fmt", "pid") });
      const before = await prisma.address.findUniqueOrThrow({ where: { id: target.id } });
      assert.equal(await code(book.updateAddress(attacker, target.id, input({ address: "HACKED 1 Street" }), absent)), "NOT_FOUND");
      assert.deepEqual(await prisma.address.findUniqueOrThrow({ where: { id: target.id } }), before);
    });

    it("REJECTS deleting another customer's address", async () => {
      const victim = await makeUser("victim-del");
      const attacker = await makeUser("attacker-del");
      const target = await add(victim);
      assert.equal(await code(book.deleteAddress(attacker, target.id)), "NOT_FOUND");
      assert.equal(await prisma.address.count({ where: { id: target.id } }), 1);
    });

    it("REJECTS setting another customer's address as default, changing neither customer's default", async () => {
      const victim = await makeUser("victim-def");
      const attacker = await makeUser("attacker-def");
      const v1 = await add(victim);
      const v2 = await add(victim);
      const a1 = await add(attacker);
      assert.equal(await code(book.setDefaultAddress(attacker, v2.id)), "NOT_FOUND");
      assert.deepEqual((await defaults(victim)).map((row) => row.id), [v1.id]);
      assert.deepEqual((await defaults(attacker)).map((row) => row.id), [a1.id]);
    });

    it("an unknown address id is the same generic NOT_FOUND as someone else's (no existence oracle)", async () => {
      const userId = await makeUser("unknown");
      await add(userId);
      const missing = randomUUID();
      assert.equal(await code(book.updateAddress(userId, missing, input(), absent)), "NOT_FOUND");
      assert.equal(await code(book.deleteAddress(userId, missing)), "NOT_FOUND");
      assert.equal(await code(book.setDefaultAddress(userId, missing)), "NOT_FOUND");
    });

    it("deleting a non-default address leaves the default alone", async () => {
      const userId = await makeUser("del-nondefault");
      const a = await add(userId);
      const b = await add(userId);
      await book.deleteAddress(userId, b.id);
      assert.deepEqual((await defaults(userId)).map((row) => row.id), [a.id]);
      assert.equal((await rows(userId)).length, 1);
    });

    it("deleting the DEFAULT promotes the most recently updated remaining address", async () => {
      const userId = await makeUser("del-default");
      const a = await add(userId, { label: "default" });
      const b = await add(userId, { label: "old" });
      const c = await add(userId, { label: "newest" });
      const d = await add(userId, { label: "middle" });
      await setUpdatedAt(b.id, "2026-01-01T00:00:00Z");
      await setUpdatedAt(c.id, "2026-03-01T00:00:00Z");
      await setUpdatedAt(d.id, "2026-02-01T00:00:00Z");
      await book.deleteAddress(userId, a.id);
      assert.deepEqual((await defaults(userId)).map((row) => row.id), [c.id]);
      assert.equal((await rows(userId)).length, 3);
    });

    it("breaks a tie on updatedAt with the smallest id, deterministically", async () => {
      const userId = await makeUser("tiebreak");
      const a = await add(userId);
      const b = await add(userId);
      const c = await add(userId);
      await setUpdatedAt(b.id, "2026-05-05T10:00:00Z");
      await setUpdatedAt(c.id, "2026-05-05T10:00:00Z");
      await book.deleteAddress(userId, a.id);
      const expected = [b.id, c.id].sort()[0];
      assert.deepEqual((await defaults(userId)).map((row) => row.id), [expected]);
    });

    it("deleting the LAST address leaves no default and clears the legacy copy so it cannot reappear", async () => {
      const legacy = { fullName: "Legacy Person", address: "1 Legacy Street", city: "Cairo", postalCode: "11511", country: "Egypt" };
      const userId = await makeUser("del-last", legacy);
      const only = await add(userId);
      assert.deepEqual((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).address, legacy, "legacy untouched by creating an address");
      await book.deleteAddress(userId, only.id);
      assert.equal((await rows(userId)).length, 0);
      assert.equal((await defaults(userId)).length, 0);
      assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).address, null);
      assert.equal(await book.getSavedAddress(userId), undefined, "a deleted address is not resurrected from legacy");
    });

    it("setting the default switches it and leaves exactly one; setting the current default again is a no-op", async () => {
      const userId = await makeUser("setdef");
      const a = await add(userId);
      const b = await add(userId);
      await book.setDefaultAddress(userId, b.id);
      assert.deepEqual((await defaults(userId)).map((row) => row.id), [b.id]);
      const stamp = (await prisma.address.findUniqueOrThrow({ where: { id: b.id } })).updatedAt;
      await book.setDefaultAddress(userId, b.id);
      assert.deepEqual((await prisma.address.findUniqueOrThrow({ where: { id: b.id } })).updatedAt, stamp);
      await book.setDefaultAddress(userId, a.id);
      assert.deepEqual((await defaults(userId)).map((row) => row.id), [a.id]);
    });

    it("caps a customer at 10 addresses and keeps exactly one default", async () => {
      const userId = await makeUser("limit");
      for (let i = 0; i < 10; i += 1) await add(userId, { label: `L${i}` });
      assert.equal(await code(add(userId, { label: "eleventh" })), "LIMIT_REACHED");
      assert.equal((await rows(userId)).length, 10);
      assert.equal((await defaults(userId)).length, 1);
    });

    it("a user who no longer exists gets the same generic NOT_FOUND (no foreign rows are ever created)", async () => {
      const ghost = randomUUID();
      assert.equal(await code(add(ghost)), "NOT_FOUND");
      assert.equal(await prisma.address.count({ where: { userId: ghost } }), 0);
    });
  });

  /* ===================================================================== B. database-enforced integrity */
  describe("B. integrity enforced by PostgreSQL itself", () => {
    const insert = (userId: string, extra: { isDefault?: boolean; latitude?: unknown; longitude?: unknown; formattedAddress?: string | null; placeId?: string | null; fullName?: string; label?: string | null } = {}) =>
      prisma.$executeRawUnsafe(
        `INSERT INTO "Address" ("userId","fullName","address","city","postalCode","country","label","latitude","longitude","formattedAddress","placeId","isDefault","updatedAt")
         VALUES ($1::uuid,$2,'12 Tahrir St','Cairo','11511','Egypt',$3,$4::float8,$5::float8,$6,$7,$8,now())`,
        userId, extra.fullName ?? "Nora Ali", extra.label ?? null, extra.latitude ?? null, extra.longitude ?? null,
        extra.formattedAddress ?? null, extra.placeId ?? null, extra.isDefault ?? false,
      );
    const rejected = async (promise: Promise<unknown>, constraint: string) => {
      await assert.rejects(promise, (error: Error) => error.message.includes(constraint), `expected ${constraint}`);
    };

    it("rejects a second default for the same user (partial unique index) even with direct SQL", async () => {
      const userId = await makeUser("db-default");
      await insert(userId, { isDefault: true });
      await rejected(insert(userId, { isDefault: true }), "Address_one_default_per_user");
      assert.equal((await defaults(userId)).length, 1);
    });

    it("allows many NON-default addresses, and a default for each of several users", async () => {
      const a = await makeUser("db-many-a");
      const b = await makeUser("db-many-b");
      for (let i = 0; i < 5; i += 1) await insert(a);
      await insert(a, { isDefault: true });
      await insert(b, { isDefault: true });
      assert.equal((await rows(a)).length, 6);
      assert.equal((await defaults(b)).length, 1);
    });

    it("stores latitude and longitude together or not at all", async () => {
      const userId = await makeUser("db-pair");
      await rejected(insert(userId, { latitude: 30.04 }), "Address_coordinates_pair_check");
      await rejected(insert(userId, { longitude: 31.23 }), "Address_coordinates_pair_check");
      await insert(userId, { latitude: 30.04, longitude: 31.23 });
      await insert(userId);
    });

    it("rejects invalid coordinate ranges, NaN and Infinity", async () => {
      const userId = await makeUser("db-range");
      await rejected(insert(userId, { latitude: 91, longitude: 31 }), "Address_latitude_range_check");
      await rejected(insert(userId, { latitude: -91, longitude: 31 }), "Address_latitude_range_check");
      await rejected(insert(userId, { latitude: 30, longitude: 181 }), "Address_longitude_range_check");
      await rejected(insert(userId, { latitude: 30, longitude: -181 }), "Address_longitude_range_check");
      await rejected(insert(userId, { latitude: "NaN", longitude: 31 }), "Address_latitude_range_check");
      await rejected(insert(userId, { latitude: 30, longitude: "Infinity" }), "Address_longitude_range_check");
      await rejected(insert(userId, { latitude: "-Infinity", longitude: 31 }), "Address_latitude_range_check");
      await insert(userId, { latitude: 90, longitude: -180 }); // the exact global limits are valid
    });

    it("map metadata cannot exist without a pin; required text and labels cannot be blank", async () => {
      const userId = await makeUser("db-meta");
      await rejected(insert(userId, { formattedAddress: "orphan" }), "Address_map_metadata_requires_pin_check");
      await rejected(insert(userId, { placeId: "orphan" }), "Address_map_metadata_requires_pin_check");
      await insert(userId, { latitude: 30, longitude: 31, formattedAddress: "ok", placeId: "ok" });
      await rejected(insert(userId, { fullName: "   " }), "Address_required_text_not_blank_check");
      await rejected(insert(userId, { label: "   " }), "Address_label_not_blank_check");
    });

    it("every address belongs to exactly one existing user, and deleting the user removes their addresses", async () => {
      await rejected(insert(randomUUID()), "Address_userId_fkey");
      const userId = await makeUser("db-cascade");
      await insert(userId);
      await insert(userId);
      await prisma.user.delete({ where: { id: userId } });
      assert.equal(await prisma.address.count({ where: { userId } }), 0);
      created.users.splice(created.users.indexOf(userId), 1);
    });

    it("has NO foreign key between orders and addresses, and the only foreign key on Address is to User", async () => {
      const fks = await prisma.$queryRaw<{ from_table: string; to_table: string }[]>`
        SELECT conrelid::regclass::text AS from_table, confrelid::regclass::text AS to_table
        FROM pg_constraint WHERE contype = 'f' AND (conrelid = '"Address"'::regclass OR confrelid = '"Address"'::regclass)`;
      assert.deepEqual(fks.map((fk) => `${fk.from_table}->${fk.to_table}`), ['"Address"->"User"']);
    });

    it("the default-address index is partial and unique, and the list index exists", async () => {
      const indexes = await prisma.$queryRaw<{ indexname: string; indexdef: string }[]>`SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'Address'`;
      const byName = Object.fromEntries(indexes.map((index) => [index.indexname, index.indexdef]));
      assert.match(byName["Address_one_default_per_user"], /CREATE UNIQUE INDEX .* \("userId"\) WHERE \("isDefault" = true\)/);
      assert.match(byName["Address_userId_updatedAt_idx"], /\("userId", "updatedAt" DESC\)/);
      assert.ok(byName["Address_pkey"]);
    });

    it("matches the Prisma model: every column, type, length and nullability in schema.prisma exists in the migrated table", async () => {
      // This introspection check is NOT `prisma migrate diff` (the Prisma schema engine cannot be downloaded in
      // the review sandbox); it compares the Address model in schema.prisma to information_schema.
      const schema = readFileSync(path.resolve(__dirname, "../../prisma/schema.prisma"), "utf8").replace(/\r\n/g, "\n");
      const block = schema.slice(schema.indexOf("model Address {"), schema.indexOf("\n}\n", schema.indexOf("model Address {")));
      const fields = [...block.matchAll(/^\s{2}(\w+)\s+(String|Float|Boolean|DateTime)(\?)?\s*(.*)$/gm)].map((m) => ({ name: m[1], type: m[2], optional: m[3] === "?", attrs: m[4] }));
      assert.equal(fields.length, 16);
      const columns = await prisma.$queryRaw<{ column_name: string; data_type: string; is_nullable: string; character_maximum_length: number | null; column_default: string | null }[]>`
        SELECT column_name, data_type, is_nullable, character_maximum_length, column_default FROM information_schema.columns WHERE table_name = 'Address' AND table_schema = current_schema()`;
      assert.equal(columns.length, fields.length, "no extra or missing columns");
      for (const field of fields) {
        const column = columns.find((c) => c.column_name === field.name);
        assert.ok(column, `column ${field.name}`);
        assert.equal(column.is_nullable === "YES", field.optional, `${field.name} nullability`);
        const varchar = /@db\.VarChar\((\d+)\)/.exec(field.attrs);
        const expectedType = field.attrs.includes("@db.Uuid") ? "uuid" : varchar ? "character varying" : field.type === "Float" ? "double precision" : field.type === "Boolean" ? "boolean" : "timestamp without time zone";
        assert.equal(column.data_type, expectedType, `${field.name} type`);
        if (varchar) assert.equal(column.character_maximum_length, Number(varchar[1]), `${field.name} length`);
      }
      assert.match(columns.find((c) => c.column_name === "isDefault")!.column_default ?? "", /false/);
      assert.match(columns.find((c) => c.column_name === "id")!.column_default ?? "", /gen_random_uuid/);
    });
  });

  /* ===================================================================== C. coordinates */
  describe("C. map coordinates are preserved only for the text they were confirmed against", () => {
    const PIN = pin(30.0444, 31.2357, "12 Tahrir St, Giza, Egypt", "place-1");
    const pinOf = (row: { latitude: number | null; longitude: number | null; formattedAddress: string | null; placeId: string | null }) =>
      [row.latitude, row.longitude, row.formattedAddress, row.placeId];

    it("stores a confirmed pin with its formatted address and place id on create", async () => {
      const userId = await makeUser("pin-create");
      const created = await add(userId, {}, { fields: PIN });
      assert.deepEqual(pinOf((await rows(userId))[0]), [30.0444, 31.2357, "12 Tahrir St, Giza, Egypt", "place-1"]);
      assert.deepEqual(created.location, { latitude: 30.0444, longitude: 31.2357, formattedAddress: "12 Tahrir St, Giza, Egypt", placeId: "place-1" });
    });

    it("never fabricates a pin: no supplied pin, empty or invalid fields on create all store none", async () => {
      const userId = await makeUser("pin-none");
      for (const fields of [absent, { state: "empty" }, { state: "invalid" }] as Fields[]) await add(userId, {}, { fields });
      for (const row of await rows(userId)) assert.deepEqual(pinOf(row), [null, null, null, null]);
    });

    it("PRESERVES the pin on update when street and city are unchanged and no map fields are sent", async () => {
      const userId = await makeUser("pin-keep");
      const a = await add(userId, {}, { fields: PIN });
      await book.updateAddress(userId, a.id, input({ fullName: "Nora A. Ali", phone: "+201001234567", label: "Home address" }), absent);
      assert.deepEqual(pinOf((await rows(userId))[0]), [30.0444, 31.2357, "12 Tahrir St, Giza, Egypt", "place-1"]);
    });

    it("CLEARS the pin and its metadata when the STREET changes without a newly confirmed location", async () => {
      const userId = await makeUser("pin-street");
      const a = await add(userId, {}, { fields: PIN });
      await book.updateAddress(userId, a.id, input({ address: "14 Tahrir St" }), absent);
      assert.deepEqual(pinOf((await rows(userId))[0]), [null, null, null, null]);
    });

    it("CLEARS the pin and its metadata when the CITY changes without a newly confirmed location", async () => {
      const userId = await makeUser("pin-city");
      const a = await add(userId, {}, { fields: PIN });
      await book.updateAddress(userId, a.id, input({ city: "Giza" }), { state: "invalid" });
      assert.deepEqual(pinOf((await rows(userId))[0]), [null, null, null, null]);
    });

    it("stores a NEWLY CONFIRMED pin together with a changed address", async () => {
      const userId = await makeUser("pin-new");
      const a = await add(userId, {}, { fields: PIN });
      await book.updateAddress(userId, a.id, input({ address: "5 Corniche", city: "Alexandria" }), pin(31.2001, 29.9187, "5 Corniche, Alexandria", "alex"));
      assert.deepEqual(pinOf((await rows(userId))[0]), [31.2001, 29.9187, "5 Corniche, Alexandria", "alex"]);
    });

    it("removes the pin only on an explicit empty submission, and ignores invalid map input (never erases good data)", async () => {
      const userId = await makeUser("pin-explicit");
      const a = await add(userId, {}, { fields: PIN });
      await book.updateAddress(userId, a.id, input(), { state: "invalid" });
      assert.deepEqual(pinOf((await rows(userId))[0]), [30.0444, 31.2357, "12 Tahrir St, Giza, Egypt", "place-1"]);
      await book.updateAddress(userId, a.id, input(), { state: "empty" });
      assert.deepEqual(pinOf((await rows(userId))[0]), [null, null, null, null]);
    });

    it("case and spacing edits do not count as an address change", async () => {
      const userId = await makeUser("pin-case");
      const a = await add(userId, {}, { fields: PIN });
      await book.updateAddress(userId, a.id, input({ address: "  12   TAHRIR st ", city: " cairo" }), absent);
      assert.equal((await rows(userId))[0].latitude, 30.0444);
    });

    it("profile save: updates the default address IN PLACE, keeps the pin, label and other addresses, and never duplicates", async () => {
      const userId = await makeUser("profile-keep");
      const home = await add(userId, { label: "Home address" }, { fields: PIN });
      const work = await add(userId, { label: "Work address", address: "77 Work Road" });
      for (let i = 0; i < 3; i += 1) {
        await book.saveProfileAddress(userId, "New Name", { fullName: "Nora A. Ali", address: "12 Tahrir St", city: "Cairo", postalCode: "11511", country: "Egypt", phone: "+201001234567" }, absent);
      }
      const all = await rows(userId);
      assert.equal(all.length, 2, "repeated profile saves create no duplicates");
      const updatedHome = all.find((row) => row.id === home.id)!;
      assert.equal(updatedHome.fullName, "Nora A. Ali");
      assert.equal(updatedHome.phone, "+201001234567");
      assert.equal(updatedHome.label, "Home address", "the profile form has no label field, so the label is untouched");
      assert.deepEqual(pinOf(updatedHome), [30.0444, 31.2357, "12 Tahrir St, Giza, Egypt", "place-1"]);
      assert.equal(updatedHome.isDefault, true);
      assert.equal(all.find((row) => row.id === work.id)!.address, "77 Work Road", "other addresses are untouched");
      assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).name, "New Name");
    });

    it("profile save: clears the pin when street or city changes (no stale coordinates for a different address)", async () => {
      const userId = await makeUser("profile-clear");
      const home = await add(userId, {}, { fields: PIN });
      await book.saveProfileAddress(userId, "N", { fullName: "Nora Ali", address: "99 Other Street", city: "Cairo", postalCode: "11511", country: "Egypt", phone: undefined }, absent);
      assert.deepEqual(pinOf((await prisma.address.findUniqueOrThrow({ where: { id: home.id } }))), [null, null, null, null]);
    });

    it("profile save with no address yet creates the first one as the default", async () => {
      const userId = await makeUser("profile-first");
      await book.saveProfileAddress(userId, "Fresh", { fullName: "Fresh Person", address: "1 First Street", city: "Cairo", postalCode: "11511", country: "Egypt", phone: undefined }, absent);
      const all = await rows(userId);
      assert.equal(all.length, 1);
      assert.equal(all[0].isDefault, true);
      assert.equal(all[0].label, null);
    });

    it("profile save repairs a missing default instead of creating a second address", async () => {
      const userId = await makeUser("profile-heal");
      const a = await add(userId, { label: "A" });
      await prisma.address.update({ where: { id: a.id }, data: { isDefault: false } }); // corrupt: has addresses, no default
      await book.saveProfileAddress(userId, "N", { fullName: "Nora Ali", address: "12 Tahrir St", city: "Cairo", postalCode: "11511", country: "Egypt", phone: undefined }, absent);
      assert.equal((await rows(userId)).length, 1);
      assert.equal((await defaults(userId)).length, 1);
    });
  });

  /* ===================================================================== D. profile action */
  describe("D. the real profile action", () => {
    const profileForm = (over: Record<string, string> = {}) =>
      formOf({ name: "Nora Account", fullName: "Nora Ali", address: "12 Tahrir St", city: "Cairo", postalCode: "11511", country: "Egypt", phone: "01001234567", ...over });

    it("writes the address to the default Address row, the name to the user, and leaves legacy User.address untouched", async () => {
      const legacy = { fullName: "Old Legacy", address: "1 Legacy Street", city: "Cairo", postalCode: "11511", country: "Egypt" };
      const userId = await makeUser("profile-action", legacy);
      const state = await as(userId, () => profileActions.updateProfileAction({}, profileForm()));
      assert.equal(state.success, true);
      const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
      assert.equal(user.name, "Nora Account");
      assert.deepEqual(user.address, legacy, "the legacy column is never written any more");
      const all = await rows(userId);
      assert.equal(all.length, 1);
      assert.equal(all[0].isDefault, true);
      assert.equal(all[0].address, "12 Tahrir St");
    });

    it("keeps saved map coordinates when the profile is saved with the same street and city", async () => {
      const userId = await makeUser("profile-coords");
      await add(userId, {}, { fields: pin(30.0444, 31.2357, "Fmt", "pid") });
      const state = await as(userId, () => profileActions.updateProfileAction({}, profileForm({ phone: "01009998888" })));
      assert.equal(state.success, true);
      const row = (await rows(userId))[0];
      assert.deepEqual([row.latitude, row.longitude, row.formattedAddress, row.placeId, row.phone], [30.0444, 31.2357, "Fmt", "pid", "01009998888"]);
    });

    it("drops the pin when the profile changes the street, and normalizes Arabic phone digits before saving", async () => {
      const userId = await makeUser("profile-street");
      await add(userId, {}, { fields: pin(30.0444, 31.2357, "Fmt", "pid") });
      await as(userId, () => profileActions.updateProfileAction({}, profileForm({ address: "88 Different Road", phone: "٠١٠٠١٢٣٤٥٦٧" })));
      const row = (await rows(userId))[0];
      assert.deepEqual([row.latitude, row.longitude, row.formattedAddress, row.placeId], [null, null, null, null]);
      assert.equal(row.phone, "01001234567");
    });

    it("rejects invalid input with field errors and changes nothing", async () => {
      const userId = await makeUser("profile-invalid");
      const a = await add(userId);
      const state = await as(userId, () => profileActions.updateProfileAction({}, profileForm({ city: "C", phone: "abc12345" })));
      assert.equal(state.success, false);
      assert.ok(state.fieldErrors?.city?.length && state.fieldErrors?.phone?.length);
      assert.equal((await prisma.address.findUniqueOrThrow({ where: { id: a.id } })).city, "Cairo");
    });

    it("revalidates the profile, address book and checkout, and refuses an unauthenticated request", async () => {
      const userId = await makeUser("profile-reval");
      revalidated.length = 0;
      await as(userId, () => profileActions.updateProfileAction({}, profileForm()));
      assert.deepEqual([...new Set(revalidated)].sort(), ["/account/addresses", "/account/profile", "/checkout"]);
      const anonymous = await as(null, () => profileActions.updateProfileAction({}, profileForm()));
      assert.equal(anonymous.success, false);
    });
  });

  /* ===================================================================== E. checkout compatibility */
  describe("E. checkout and profile read the default address, with a safe legacy fallback", () => {
    const legacy = { fullName: "Legacy Person", address: "1 Legacy Street", city: "Cairo", postalCode: "11511", country: "Egypt", phone: "+201000000000" };

    it("returns the DEFAULT address (not the most recent) in the checkout/profile shape, with its pin", async () => {
      const userId = await makeUser("compat-default", legacy);
      await add(userId, { label: "A", address: "1 A Street" });
      const b = await add(userId, { label: "B", address: "2 B Street", phone: "01005550000" }, { fields: pin(30.0444, 31.2357, "Fmt", "pid") });
      await book.setDefaultAddress(userId, b.id);
      await add(userId, { label: "C", address: "3 C Street" });
      const saved = await book.getSavedAddress(userId);
      assert.equal(saved?.address, "2 B Street");
      assert.equal(saved?.phone, "01005550000");
      assert.deepEqual([saved?.latitude, saved?.longitude, saved?.formattedAddress, saved?.placeId], [30.0444, 31.2357, "Fmt", "pid"]);
      assert.equal(saved && "label" in saved, false);
    });

    it("prefers the address book over legacy data, even when legacy differs", async () => {
      const userId = await makeUser("compat-prefer", legacy);
      await add(userId, { address: "50 Book Street" });
      assert.equal((await book.getSavedAddress(userId))?.address, "50 Book Street");
    });

    it("falls back to valid legacy User.address only when there are NO address rows", async () => {
      const userId = await makeUser("compat-fallback", legacy);
      const saved = await book.getSavedAddress(userId);
      assert.equal(saved?.address, "1 Legacy Street");
      assert.equal(saved?.phone, "+201000000000");
    });

    it("ignores invalid or missing legacy data", async () => {
      assert.equal(await book.getSavedAddress(await makeUser("compat-none")), undefined);
      assert.equal(await book.getSavedAddress(await makeUser("compat-bad", { fullName: "A", city: 5 })), undefined);
      assert.equal(await book.getSavedAddress(await makeUser("compat-array", ["x"])), undefined);
    });

    it("a corrupt address row yields no prefill and does NOT fall back to stale legacy data", async () => {
      const userId = await makeUser("compat-corrupt", legacy);
      const row = await add(userId);
      await prisma.address.update({ where: { id: row.id }, data: { fullName: "A" } }); // passes the DB checks, fails the shared schema
      assert.equal(await book.getSavedAddress(userId), undefined);
    });

    it("reading never writes: no rows are created from legacy data", async () => {
      const userId = await makeUser("compat-readonly", legacy);
      await book.getSavedAddress(userId);
      await book.getSavedAddress(userId);
      assert.equal((await rows(userId)).length, 0);
    });

    it("selects the default for a user whose rows have no default flag (deterministic, read-only)", async () => {
      const userId = await makeUser("compat-nodefault");
      const a = await add(userId, { address: "1 First Street" });
      const b = await add(userId, { address: "2 Second Street" });
      await prisma.address.updateMany({ where: { userId }, data: { isDefault: false } });
      await setUpdatedAt(a.id, "2026-01-01T00:00:00Z");
      await setUpdatedAt(b.id, "2026-02-01T00:00:00Z");
      assert.equal((await book.getSavedAddress(userId))?.address, "2 Second Street");
      assert.equal((await defaults(userId)).length, 0, "reading did not repair anything");
    });
  });

  /* ===================================================================== F. actions: security */
  describe("F. Server Actions: authentication, ownership and curated results", () => {
    const NOT_FOUND = "We couldn't find that address.";
    const SIGN_IN = "Please sign in to manage your addresses.";

    it("rejects EVERY action when unauthenticated and changes nothing", async () => {
      const userId = await makeUser("act-anon");
      const a = await add(userId);
      const before = await prisma.address.findUniqueOrThrow({ where: { id: a.id } });
      const results = await as(null, async () => [
        await addressActions.createAddressAction({}, validForm()),
        await addressActions.updateAddressAction({}, validForm({ addressId: a.id, address: "HACKED 1 Street" })),
        await addressActions.deleteAddressAction({}, formOf({ addressId: a.id })),
        await addressActions.setDefaultAddressAction({}, formOf({ addressId: a.id })),
      ]);
      for (const result of results) assert.deepEqual(result, { success: false, message: SIGN_IN });
      assert.deepEqual(await prisma.address.findUniqueOrThrow({ where: { id: a.id } }), before);
      assert.equal((await rows(userId)).length, 1);
    });

    it("rejects update, delete and set-default of ANOTHER customer's address via id substitution, changing nothing", async () => {
      const victim = await makeUser("act-victim");
      const attacker = await makeUser("act-attacker");
      const v1 = await add(victim, { label: "Victim 1" });
      const v2 = await add(victim, { label: "Victim 2" });
      await add(attacker);
      const snapshot = await rows(victim);
      const results = await as(attacker, async () => [
        await addressActions.updateAddressAction({}, validForm({ addressId: v2.id, address: "HACKED 1 Street" })),
        await addressActions.deleteAddressAction({}, formOf({ addressId: v1.id })),
        await addressActions.setDefaultAddressAction({}, formOf({ addressId: v2.id })),
      ]);
      for (const result of results) assert.deepEqual(result, { success: false, message: NOT_FOUND });
      assert.deepEqual(await rows(victim), snapshot, "the victim's rows are byte-for-byte unchanged");
    });

    it("IGNORES a client-supplied userId: the address is created for the signed-in user only", async () => {
      const victim = await makeUser("act-spoof-victim");
      const attacker = await makeUser("act-spoof-attacker");
      const result = await as(attacker, () => addressActions.createAddressAction({}, validForm({ userId: victim, user: victim, ownerId: victim, isDefault: "true" })));
      assert.equal(result.success, true);
      assert.equal((await rows(victim)).length, 0);
      const mine = await rows(attacker);
      assert.equal(mine.length, 1);
      assert.equal(mine[0].userId, attacker);
    });

    it("rejects malformed ids and malformed fields before touching the database", async () => {
      const userId = await makeUser("act-malformed");
      const a = await add(userId);
      const results = await as(userId, async () => [
        await addressActions.updateAddressAction({}, validForm({ addressId: "not-a-uuid" })),
        await addressActions.updateAddressAction({}, validForm()),
        await addressActions.deleteAddressAction({}, formOf({ addressId: "1; DROP TABLE \"Address\"" })),
        await addressActions.deleteAddressAction({}, formOf({})),
        await addressActions.setDefaultAddressAction({}, formOf({ addressId: "../../x" })),
      ]);
      for (const result of results) assert.deepEqual(result, { success: false, message: NOT_FOUND });
      const invalid = await as(userId, () => addressActions.createAddressAction({}, validForm({ fullName: "A", postalCode: "", phone: "abc12345", label: "x".repeat(41) })));
      assert.equal(invalid.success, false);
      assert.equal(invalid.message, "Please correct the highlighted fields.");
      for (const field of ["fullName", "postalCode", "phone", "label"]) assert.ok(invalid.fieldErrors?.[field]?.length, field);
      assert.equal((await rows(userId)).length, 1, "nothing was created");
      assert.equal((await prisma.address.findUniqueOrThrow({ where: { id: a.id } })).address, "12 Tahrir St");
    });

    it("succeeds for the owner end to end and revalidates the account, profile and checkout paths", async () => {
      const userId = await makeUser("act-ok");
      revalidated.length = 0;
      const createdState = await as(userId, () => addressActions.createAddressAction({}, validForm({ label: "Home address", phone: "٠١٠٠١٢٣٤٥٦٧", latitude: "30.0444", longitude: "31.2357", formattedAddress: "Fmt", placeId: "pid" })));
      assert.equal(createdState.success, true);
      assert.equal(createdState.message, "Address saved.");
      assert.deepEqual([...new Set(revalidated)].sort(), ["/account/addresses", "/account/profile", "/checkout"]);
      const row = (await rows(userId))[0];
      assert.deepEqual([row.label, row.phone, row.latitude, row.longitude, row.isDefault], ["Home address", "01001234567", 30.0444, 31.2357, true]);

      const second = await as(userId, () => addressActions.createAddressAction({}, validForm({ address: "2 Second Street", makeDefault: "true" })));
      assert.equal(second.success, true);
      assert.deepEqual((await defaults(userId)).map((r) => r.address), ["2 Second Street"]);

      const updated = await as(userId, () => addressActions.updateAddressAction({}, validForm({ addressId: row.id, address: "12 Tahrir St", label: "Renamed", latitude: "30.0444", longitude: "31.2357", formattedAddress: "Fmt", placeId: "pid" })));
      assert.equal(updated.message, "Address updated.");
      assert.equal((await prisma.address.findUniqueOrThrow({ where: { id: row.id } })).label, "Renamed");

      const switched = await as(userId, () => addressActions.setDefaultAddressAction({}, formOf({ addressId: row.id })));
      assert.equal(switched.message, "Default address updated.");
      assert.deepEqual((await defaults(userId)).map((r) => r.id), [row.id]);

      const deleted = await as(userId, () => addressActions.deleteAddressAction({}, formOf({ addressId: row.id })));
      assert.equal(deleted.message, "Address deleted.");
      assert.equal((await defaults(userId)).length, 1, "the other address was promoted to default");
    });

    it("edits through the action preserve, invalidate or remove the pin per the form's map fields", async () => {
      const userId = await makeUser("act-pin");
      const a = await add(userId, {}, { fields: pin(30.0444, 31.2357, "Fmt", "pid") });
      const edit = (over: Record<string, string>) => as(userId, () => addressActions.updateAddressAction({}, validForm({ addressId: a.id, ...over })));
      const pinNow = async () => { const r = await prisma.address.findUniqueOrThrow({ where: { id: a.id } }); return [r.latitude, r.longitude, r.formattedAddress, r.placeId]; };
      const same = { latitude: "30.0444", longitude: "31.2357", formattedAddress: "Fmt", placeId: "pid" };

      await edit({ label: "no map fields sent" });
      assert.deepEqual(await pinNow(), [30.0444, 31.2357, "Fmt", "pid"], "absent map fields + unchanged text keeps the pin");
      await edit({ ...same, label: "round trip" });
      assert.deepEqual(await pinNow(), [30.0444, 31.2357, "Fmt", "pid"]);
      await edit({ latitude: "garbage", longitude: "31" });
      assert.deepEqual(await pinNow(), [30.0444, 31.2357, "Fmt", "pid"], "invalid map input never erases a good pin");
      await edit({ ...same, latitude: "31.2001", longitude: "29.9187", formattedAddress: "New", placeId: "n", address: "5 Corniche", city: "Alexandria" });
      assert.deepEqual(await pinNow(), [31.2001, 29.9187, "New", "n"], "a newly confirmed pin is stored");
      await edit({ address: "6 Other Street", city: "Alexandria" });
      assert.deepEqual(await pinNow(), [null, null, null, null], "a changed street without a confirmed pin clears it");
      await edit({ ...same, address: "6 Other Street", city: "Alexandria" });
      assert.equal((await pinNow())[0], 30.0444, "map fields sent with the new text count as a confirmation");
      await edit({ latitude: "", longitude: "", formattedAddress: "", placeId: "", address: "6 Other Street", city: "Alexandria" });
      assert.deepEqual(await pinNow(), [null, null, null, null], "empty map fields are an explicit removal");
    });

    it("returns only curated messages: no ids, SQL, stack traces or other customers' data", async () => {
      const userId = await makeUser("act-leak");
      const ghost = randomUUID();
      const results = await as(ghost, async () => [
        await addressActions.createAddressAction({}, validForm()),
        await addressActions.deleteAddressAction({}, formOf({ addressId: randomUUID() })),
      ]);
      const allowed = new Set([NOT_FOUND, SIGN_IN, "Please correct the highlighted fields.", "Address saved.", "Address updated.", "Address deleted.", "Default address updated.", "You can save up to 10 addresses. Delete one to add another.", "Your addresses changed at the same time. Please try again.", "Unable to save your address right now. Please try again.", "Unable to delete your address right now. Please try again.", "Unable to change your default address right now. Please try again."]);
      for (const result of results) {
        assert.ok(allowed.has(result.message ?? ""), String(result.message));
        assert.doesNotMatch(JSON.stringify(result), /SELECT|FOR UPDATE|prisma|postgres|at \w+ \(|node_modules|[0-9a-f]{8}-[0-9a-f]{4}/i);
      }
      void userId;
    });

    it("enforces the 10-address limit through the action with a curated message", async () => {
      const userId = await makeUser("act-limit");
      for (let i = 0; i < 10; i += 1) await add(userId, { label: `L${i}` });
      const over = await as(userId, () => addressActions.createAddressAction({}, validForm()));
      assert.deepEqual(over, { success: false, message: "You can save up to 10 addresses. Delete one to add another." });
    });
  });

  /* ===================================================================== G. concurrency */
  describe("G. concurrent requests (genuinely parallel connections)", () => {
    it("30 parallel creates for one customer: exactly 10 succeed, 20 hit the limit, exactly one default", async () => {
      const userId = await makeUser("conc-create");
      const results = await Promise.all(Array.from({ length: 30 }, (_, i) => code(add(userId, { label: `P${i}`, address: `${i + 1} Parallel Street` }))));
      assert.equal(results.filter((r) => r === "no error").length, 10);
      assert.equal(results.filter((r) => r === "LIMIT_REACHED").length, 20);
      assert.equal((await rows(userId)).length, 10);
      assert.equal((await defaults(userId)).length, 1);
    });

    it("many parallel 'set default' requests across different addresses always leave exactly one default and no errors", async () => {
      const userId = await makeUser("conc-default");
      const ids: string[] = [];
      for (let i = 0; i < 8; i += 1) ids.push((await add(userId, { label: `D${i}` })).id);
      const results = await Promise.all(Array.from({ length: 40 }, (_, i) => code(book.setDefaultAddress(userId, ids[i % ids.length]))));
      assert.ok(results.every((r) => r === "no error"), JSON.stringify(results.filter((r) => r !== "no error")));
      assert.equal((await defaults(userId)).length, 1);
      assert.equal((await rows(userId)).length, 8);
    });

    it("a parallel mix of create-as-default, delete and set-default keeps the invariant: rows exist => exactly one default", async () => {
      const userId = await makeUser("conc-mix");
      const seed: string[] = [];
      for (let i = 0; i < 6; i += 1) seed.push((await add(userId, { label: `M${i}` })).id);
      const operations: Promise<unknown>[] = [];
      for (let i = 0; i < 6; i += 1) {
        operations.push(code(add(userId, { label: `N${i}` }, { makeDefault: true })));
        operations.push(code(book.deleteAddress(userId, seed[i])));
        operations.push(code(book.setDefaultAddress(userId, seed[(i + 3) % 6])));
      }
      const results = (await Promise.all(operations)) as string[];
      for (const result of results) assert.ok(["no error", "NOT_FOUND", "LIMIT_REACHED"].includes(result), result);
      const all = await rows(userId);
      assert.ok(all.length > 0);
      assert.equal((await defaults(userId)).length, 1, "exactly one default after the dust settles");
    });

    it("parallel updates and profile saves on the same default address never duplicate or lose it", async () => {
      const userId = await makeUser("conc-profile");
      await add(userId, {}, { fields: pin(30.0444, 31.2357, "Fmt", "pid") });
      await Promise.all(Array.from({ length: 12 }, (_, i) => book.saveProfileAddress(userId, `Name ${i}`, { fullName: "Nora Ali", address: "12 Tahrir St", city: "Cairo", postalCode: "11511", country: "Egypt", phone: undefined }, absent)));
      const all = await rows(userId);
      assert.equal(all.length, 1);
      assert.equal(all[0].isDefault, true);
      assert.equal(all[0].latitude, 30.0444, "the pin survived every save");
    });
  });

  /* ===================================================================== H. orders and snapshots */
  describe("H. orders: no silent overwrite of saved addresses, and snapshots stay immutable", () => {
    async function makeVariant(stock: number) {
      const n = ++counter;
      const product = await prisma.product.create({ data: { name: `Addr Product ${suffix}-${n}`, slug: `addr-product-${suffix}-${n}`, description: "Addr test", shortDescription: "Addr test", brand: "Nexora", price: "100.00", status: "ACTIVE", categoryId } });
      created.products.push(product.id);
      const variant = await prisma.productVariant.create({ data: { productId: product.id, sku: `ADDR-${suffix}-${n}`, name: "Default", price: "100.00", stock, status: "ACTIVE", isDefault: true } });
      created.variants.push(variant.id);
      return { product, variant };
    }

    async function cartFor(userId: string) {
      const { product, variant } = await makeVariant(5);
      await prisma.cart.create({
        data: {
          userId, sessionCartId: `addr-session-${suffix}-${++counter}`, itemsPrice: "0.00", totalPrice: "0.00", shippingPrice: "0.00", taxPrice: "0.00", discountPrice: "0.00", currency: "EGP",
          items: [{ productId: product.id, variantId: variant.id, sku: variant.sku, variantName: variant.name, name: product.name, slug: product.slug, image: "/test.jpg", price: variant.price.toString(), quantity: 1 }],
        },
      });
    }

    async function place(userId: string, fields: Record<string, string>) {
      const form = new FormData();
      for (const [k, v] of Object.entries({ paymentMethod: "COD", shippingMethod: "STANDARD", checkoutKey: randomUUID(), ...fields })) form.set(k, v);
      try {
        const state = await sessionUser.run(userId, () => orderActions.placeOrderAction({}, form));
        throw new Error(`no redirect: ${state.error}`);
      } catch (error) {
        const digest = (error as { digest?: string }).digest ?? "";
        const match = /^NEXT_REDIRECT;[^;]*;\/order\/([0-9a-f-]{36})/.exec(digest);
        if (!match) throw error;
        created.orders.push(match[1]);
        return match[1];
      }
    }

    const GIFT = { fullName: "Gift Recipient", address: "500 Gift Avenue", city: "Alexandria", postalCode: "21500", country: "Egypt", phone: "+201112223334", latitude: "31.2001", longitude: "29.9187", formattedAddress: "500 Gift Avenue, Alexandria", placeId: "gift-place" };

    it("a successful order does NOT overwrite the saved default address, its pin, or the legacy copy", async () => {
      const legacy = { fullName: "Legacy Person", address: "1 Legacy Street", city: "Cairo", postalCode: "11511", country: "Egypt" };
      const userId = await makeUser("order-keep", legacy);
      await add(userId, { label: "Home address" }, { fields: pin(30.0444, 31.2357, "12 Tahrir St, Giza", "home-place") });
      const second = await add(userId, { label: "Work address", address: "77 Work Road" });
      const before = await rows(userId);
      await cartFor(userId);

      const orderId = await place(userId, GIFT);

      assert.deepEqual(await rows(userId), before, "no address row was created, changed or re-timestamped");
      assert.deepEqual((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).address, legacy);
      assert.deepEqual((await defaults(userId)).map((row) => row.label), ["Home address"]);
      assert.equal((await prisma.address.findUniqueOrThrow({ where: { id: second.id } })).address, "77 Work Road");
      const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
      assert.equal(order.userId, userId);
    });

    it("the order keeps its own snapshot of the address it was placed with (including the confirmed pin)", async () => {
      const userId = await makeUser("order-snapshot");
      await add(userId, { label: "Home address" });
      await cartFor(userId);
      const orderId = await place(userId, GIFT);
      const snapshot = (await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).shippingAddress as Record<string, unknown>;
      assert.equal(snapshot.fullName, "Gift Recipient");
      assert.equal(snapshot.address, "500 Gift Avenue");
      assert.equal(snapshot.city, "Alexandria");
      assert.equal(snapshot.latitude, 31.2001);
      assert.equal(snapshot.longitude, 29.9187);
      assert.equal(snapshot.placeId, "gift-place");
    });

    it("a customer with no saved address still checks out, and checking out does not create an address-book entry", async () => {
      const userId = await makeUser("order-noaddr");
      await cartFor(userId);
      await place(userId, GIFT);
      assert.equal((await rows(userId)).length, 0, "saving a checkout address is an explicit, later action");
    });

    it("editing, re-defaulting, profile-saving or DELETING addresses never changes a historical order snapshot", async () => {
      const userId = await makeUser("order-immutable");
      const home = await add(userId, { label: "Home address" }, { fields: pin(30.0444, 31.2357, "Fmt", "pid") });
      await cartFor(userId);
      const orderId = await place(userId, { ...GIFT, fullName: "Nora Ali", address: "12 Tahrir St", city: "Cairo", postalCode: "11511", latitude: "30.0444", longitude: "31.2357", formattedAddress: "Fmt", placeId: "pid" });
      const snapshotOf = async () => JSON.stringify((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).shippingAddress);
      const original = await snapshotOf();

      await book.updateAddress(userId, home.id, input({ address: "ENTIRELY NEW 1 Street", city: "Giza" }), absent);
      assert.equal(await snapshotOf(), original, "edit");
      await book.saveProfileAddress(userId, "N", { fullName: "Someone Else", address: "9 Profile Road", city: "Cairo", postalCode: "11511", country: "Egypt", phone: undefined }, absent);
      assert.equal(await snapshotOf(), original, "profile save");
      const other = await add(userId, { address: "3 Another Street" }, { makeDefault: true });
      assert.equal(await snapshotOf(), original, "new default");
      await book.deleteAddress(userId, other.id);
      await book.deleteAddress(userId, home.id);
      assert.equal((await rows(userId)).length, 0);
      assert.equal(await snapshotOf(), original, "delete");
      assert.equal(JSON.parse(original).address, "12 Tahrir St");
    });
  });
});
