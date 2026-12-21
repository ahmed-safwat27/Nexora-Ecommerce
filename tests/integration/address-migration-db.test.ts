// Phase 4D migration and backfill, verified against a REAL PostgreSQL.
//
// The test builds a private schema inside TEST_DATABASE_URL, replays every migration that existed before
// Phase 4D, seeds users (with every legacy address shape we could think of) and an order, then applies the
// Phase 4D migration SQL exactly as written and checks the result. Nothing is mocked. It needs CREATE SCHEMA
// permission only (not CREATEDB), and drops its schema afterwards. It is NOT `prisma migrate deploy`: the
// Prisma schema engine cannot be downloaded in the review sandbox, so the SQL is applied directly. Run the
// real `prisma migrate deploy` / `migrate status` / `migrate diff` locally (docs/address-book.md).
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";

const databaseUrl = process.env.TEST_DATABASE_URL;
const MIGRATIONS = path.resolve(__dirname, "../../prisma/migrations");
const PHASE_4D = "20261128090000_add_address_book";
const BACKFILL_SCRIPT = path.resolve(__dirname, "../../scripts/address-backfill.sql");

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const legacy = (over: Record<string, unknown> = {}) => ({
  fullName: "Nora Ali", address: "12 Tahrir St, Apt 5", city: "Cairo", postalCode: "11511", country: "Egypt", ...over,
});

/** Every legacy shape. `migrated: false` means "must stay only in User.address". */
const CASES: { n: number; name: string; address: unknown | null; migrated: boolean }[] = [
  { n: 1, name: "valid, with phone and a full map pin", address: legacy({ phone: "+201001234567", latitude: 30.0444, longitude: 31.2357, formattedAddress: "12 Tahrir St, Giza, Egypt", placeId: "ChIJabc" }), migrated: true },
  { n: 2, name: "valid, text only", address: legacy({ fullName: "Omar Said", address: "7 Nile Corniche", city: "Giza", postalCode: "12311" }), migrated: true },
  { n: 3, name: "SQL NULL", address: null, migrated: false },
  { n: 4, name: "JSON null", address: "null", migrated: false },
  { n: 5, name: "JSON array", address: ["not", "an", "address"], migrated: false },
  { n: 6, name: "missing city", address: { fullName: "No City", address: "1 Main Street", postalCode: "11511", country: "Egypt" }, migrated: false },
  { n: 7, name: "city is a number", address: legacy({ city: 12345 }), migrated: false },
  { n: 8, name: "full name too short", address: legacy({ fullName: "A" }), migrated: false },
  { n: 9, name: "valid text, only a latitude (no pair) plus orphan metadata", address: legacy({ fullName: "Only Lat", address: "9 Lat Street", latitude: 30.05, formattedAddress: "orphan", placeId: "p" }), migrated: true },
  { n: 10, name: "valid text, pin outside Egypt", address: legacy({ fullName: "Abroad Pin", address: "10 Abroad Street", latitude: 48.8566, longitude: 2.3522, formattedAddress: "Paris", placeId: "paris" }), migrated: true },
  { n: 11, name: "valid text, coordinates stored as strings", address: legacy({ fullName: "String Coords", address: "11 String Street", latitude: "30.05", longitude: "31.24" }), migrated: true },
  { n: 12, name: "valid text, malformed phone", address: legacy({ fullName: "Bad Phone", address: "12 Phone Street", phone: "abc" }), migrated: true },
  { n: 13, name: "valid, padded with whitespace", address: legacy({ fullName: "  Padded Name  ", address: "\t13 Padded Street \n", city: " Cairo ", postalCode: " 11511 ", country: " Egypt " }), migrated: true },
  { n: 14, name: "valid text, absurdly large number", address: legacy({ fullName: "Huge Number", address: "14 Huge Street", latitude: 1e999, longitude: 31.2 }), migrated: true },
  { n: 15, name: "valid text, metadata without any pin", address: legacy({ fullName: "Meta No Pin", address: "15 Meta Street", formattedAddress: "no pin", placeId: "x" }), migrated: true },
  { n: 16, name: "empty object", address: {}, migrated: false },
  { n: 17, name: "valid, pin exactly on the Egypt box corner", address: legacy({ fullName: "Edge Box", address: "17 Edge Street", city: "Aswan", postalCode: "81511", latitude: 21.5, longitude: 37 }), migrated: true },
  { n: 18, name: "valid, Arabic text", address: legacy({ fullName: "نورا علي", address: "١٢ شارع التحرير", city: "القاهرة", postalCode: "11511", country: "مصر" }), migrated: true },
  { n: 19, name: "address 4 characters (too short)", address: legacy({ address: "1 St" }), migrated: false },
  { n: 20, name: "values at their maximum lengths", address: legacy({ fullName: "n".repeat(100), address: "a".repeat(200), city: "c".repeat(100), postalCode: "p".repeat(20), country: "k".repeat(100) }), migrated: true },
];

describe("Phase 4D migration and backfill (real PostgreSQL)", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let client: any;
  const schema = `mig_${randomBytes(5).toString("hex")}`;
  const notices: string[] = [];
  const hash = async (sql: string) => createHash("md5").update(JSON.stringify((await client.query(sql)).rows)).digest("hex");
  const orderHash = () => hash(`SELECT id, "shippingAddress"::text AS s, "totalPrice" FROM "Order" ORDER BY id`);
  const legacyHash = () => hash(`SELECT id, address::text AS a FROM "User" ORDER BY id`);
  const run = async (sql: string) => { await client.query(sql); };
  let before4D = { orders: "", legacy: "", users: 0, counts: {} as Record<string, number> };
  const tableCounts = async () => {
    const tables = (await client.query(`SELECT tablename FROM pg_tables WHERE schemaname = current_schema() ORDER BY 1`)).rows.map((r: { tablename: string }) => r.tablename);
    const counts: Record<string, number> = {};
    for (const table of tables) counts[table] = (await client.query(`SELECT count(*)::int AS n FROM "${table}"`)).rows[0].n;
    return counts;
  };
  let backfillSql = "";

  before(async () => {
    const { Client } = await import("pg");
    client = new Client({ connectionString: databaseUrl });
    await client.connect();
    client.on("notice", (message: { message: string }) => notices.push(message.message));
    await run(`CREATE SCHEMA "${schema}"`);
    await run(`SET search_path TO "${schema}"`);

    const folders = readdirSync(MIGRATIONS, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  // Phase 6/6.1/7/8 (Track A) and AI-1/AI-1.1/AI-2 (Track B) add additive migrations AFTER Phase 4D. Any other migration after 4D
  // still fails this guard, so "nothing but the known Track A and Track B migrations follows Phase 4D" stays enforced
  // (sorted lexicographically; Phase 9 and AI-2.1 added none).
  assert.deepEqual(folders.slice(folders.indexOf(PHASE_4D)), [PHASE_4D, "20261205090000_ai_foundation", "20261206090000_ai_quota_reservations", "20261213090000_ai_anonymous_sessions", "20261213090000_payment_reconciliation_and_refunds", "20261215090000_refund_recording_operations", "20261215091000_reconciliation_note_checks", "20261216090000_notification_types", "20261216091000_notification_infrastructure", "20261217090000_support_types", "20261217091000_support_customer_conversations"], "only the known Track A and Track B migrations follow Phase 4D");
    for (const folder of folders.filter((name) => name < PHASE_4D)) {
      await run(readFileSync(path.join(MIGRATIONS, folder, "migration.sql"), "utf8"));
    }

    for (const row of CASES) {
      const json = row.address === null ? null : typeof row.address === "string" ? row.address : JSON.stringify(row.address);
      await client.query(`INSERT INTO "User" (id, email, name, address, "updatedAt") VALUES ($1, $2, $3, $4::json, now())`, [U(row.n), `mig-${row.n}@example.test`, `Migration ${row.n}`, json]);
    }
    // Existing customers' orders, with snapshots that deliberately differ from their legacy addresses.
    for (const row of CASES.filter((c) => c.n <= 3 || c.n === 13)) {
      await client.query(
        `INSERT INTO "Order" (id, "orderNumber", "checkoutKey", "userId", "shippingAddress", "paymentMethod", "shippingMethod", currency, subtotal, "discountPrice", "shippingPrice", "taxPrice", "totalPrice", status, "updatedAt")
         VALUES (gen_random_uuid(), $1, $2, $3, $4::json, 'COD', 'STANDARD', 'EGP', 100, 0, 75, 0, 175, 'PENDING', now())`,
        [`MIG-${row.n}`, `mig-key-${row.n}`, U(row.n), JSON.stringify({ fullName: "SNAPSHOT NAME", address: `OLD STREET ${row.n}`, city: "Cairo", postalCode: "11511", country: "Egypt", latitude: 30.1, longitude: 31.3 })],
      );
    }
    before4D = { orders: await orderHash(), legacy: await legacyHash(), users: (await client.query(`SELECT count(*)::int AS n FROM "User"`)).rows[0].n, counts: await tableCounts() };
    assert.equal(before4D.users, CASES.length);

    notices.length = 0;
    await run(readFileSync(path.join(MIGRATIONS, PHASE_4D, "migration.sql"), "utf8"));
    backfillSql = readFileSync(BACKFILL_SCRIPT, "utf8");
  });

  after(async () => {
    await run(`SET search_path TO public`).catch(() => undefined);
    await run(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => undefined);
    await client?.end();
  });

  const addressOf = async (n: number) => (await client.query(`SELECT * FROM "Address" WHERE "userId" = $1`, [U(n)])).rows;
  const one = async (n: number) => { const rows = await addressOf(n); assert.equal(rows.length, 1, `user ${n} has exactly one address`); return rows[0]; };

  it("creates the table and applies cleanly on a database that already has users and orders", async () => {
    assert.equal((await client.query(`SELECT count(*)::int AS n FROM "Order"`)).rows[0].n, 4);
    assert.equal(before4D.counts["User"], CASES.length);
    assert.equal((await client.query(`SELECT to_regclass('"Address"') IS NOT NULL AS ok`)).rows[0].ok, true);
  });

  it("backfills exactly the migratable legacy addresses: one default row each, nothing for the rest", async () => {
    const expected = CASES.filter((c) => c.migrated).map((c) => c.n);
    const actual = (await client.query(`SELECT right("userId"::text, 12)::int AS n FROM "Address" ORDER BY 1`)).rows.map((r: { n: number }) => r.n);
    assert.deepEqual(actual, expected);
    assert.equal(expected.length, 12);
    assert.equal((await client.query(`SELECT count(*)::int AS n FROM "Address"`)).rows[0].n, 12);
    assert.equal((await client.query(`SELECT count(*)::int AS n FROM "Address" WHERE NOT "isDefault"`)).rows[0].n, 0, "every migrated address is that user's default");
    assert.equal((await client.query(`SELECT count(DISTINCT "userId")::int AS n FROM "Address"`)).rows[0].n, 12, "one address per user");
  });

  it("ignores NULL and JSON-null legacy values, and leaves malformed or incomplete legacy data alone and unmigrated", async () => {
    for (const row of CASES.filter((c) => !c.migrated)) {
      assert.equal((await addressOf(row.n)).length, 0, `${row.n}: ${row.name}`);
    }
  });

  it("preserves a valid address field for field, including a full map pin", async () => {
    const a = await one(1);
    assert.deepEqual(
      [a.fullName, a.address, a.city, a.postalCode, a.country, a.phone, a.latitude, a.longitude, a.formattedAddress, a.placeId, a.isDefault, a.label],
      ["Nora Ali", "12 Tahrir St, Apt 5", "Cairo", "11511", "Egypt", "+201001234567", 30.0444, 31.2357, "12 Tahrir St, Giza, Egypt", "ChIJabc", true, null],
    );
  });

  it("never invents data: no label, no phone, no coordinates where the legacy record had none", async () => {
    const b = await one(2);
    assert.deepEqual([b.label, b.phone, b.latitude, b.longitude, b.formattedAddress, b.placeId], [null, null, null, null, null, null]);
    for (const row of await client.query(`SELECT label FROM "Address"`).then((r: { rows: { label: string | null }[] }) => r.rows)) assert.equal(row.label, null);
  });

  it("keeps a valid coordinate pair (including the exact Egypt box corner) and drops every invalid pair together with its metadata", async () => {
    const corner = await one(17);
    assert.deepEqual([corner.latitude, corner.longitude], [21.5, 37]);
    for (const n of [9, 10, 11, 14, 15]) {
      const a = await one(n);
      assert.deepEqual([a.latitude, a.longitude, a.formattedAddress, a.placeId], [null, null, null, null], `${n}: ${CASES[n - 1].name}`);
    }
    for (const row of (await client.query(`SELECT latitude, longitude FROM "Address"`)).rows) {
      assert.equal(row.latitude === null, row.longitude === null, "coordinates are always a pair");
    }
  });

  it("still migrates the text of an address whose OPTIONAL parts are unusable, without the unusable parts", async () => {
    assert.equal((await one(12)).phone, null);
    assert.equal((await one(12)).address, "12 Phone Street");
    assert.equal((await one(9)).fullName, "Only Lat");
  });

  it("trims whitespace but changes nothing else, and keeps Arabic text and maximum-length values intact", async () => {
    const padded = await one(13);
    assert.deepEqual([padded.fullName, padded.address, padded.city, padded.postalCode, padded.country], ["Padded Name", "13 Padded Street", "Cairo", "11511", "Egypt"]);
    const arabic = await one(18);
    assert.deepEqual([arabic.fullName, arabic.address, arabic.city, arabic.country], ["نورا علي", "١٢ شارع التحرير", "القاهرة", "مصر"]);
    const max = await one(20);
    assert.deepEqual([max.fullName.length, max.address.length, max.city.length, max.postalCode.length, max.country.length], [100, 200, 100, 20, 100]);
  });

  it("leaves the legacy User.address column and every user row exactly as it was", async () => {
    assert.equal(await legacyHash(), before4D.legacy);
    assert.equal((await client.query(`SELECT count(*)::int AS n FROM "User"`)).rows[0].n, before4D.users);
    for (const row of CASES.filter((c) => !c.migrated && c.address !== null && c.address !== "null")) {
      const stored = (await client.query(`SELECT address FROM "User" WHERE id = $1`, [U(row.n)])).rows[0].address;
      assert.deepEqual(stored, row.address, `${row.n}: the unmigrated legacy value is still in User.address`);
    }
  });

  it("leaves existing orders and their shipping snapshots byte-for-byte unchanged", async () => {
    assert.equal(await orderHash(), before4D.orders);
    const snapshots = (await client.query(`SELECT "shippingAddress" AS s FROM "Order"`)).rows.map((r: { s: { fullName: string } }) => r.s.fullName);
    assert.ok(snapshots.length > 0 && snapshots.every((name: string) => name === "SNAPSHOT NAME"));
  });

  it("modifies no unrelated table: every pre-existing table has exactly the row count it had, and only Address is new", async () => {
    const after = await tableCounts();
    const { Address, ...others } = after;
    assert.deepEqual(others, before4D.counts);
    assert.equal(Address, 12);
  });

  it("reports the counts through a NOTICE (counts only, no customer data)", () => {
    const message = notices.find((text) => text.startsWith("Phase 4D address backfill"));
    assert.ok(message, notices.join("|"));
    assert.match(message, /17 legacy address object\(s\) found, 12 address row\(s\) now in "Address", 5 left only in "User"\."address"/);
    assert.doesNotMatch(message, /Nora|Tahrir|\+2010/);
  });

  it("holds the database-level rules on the migrated rows: one default each, constraints enforced", async () => {
    assert.equal((await client.query(`SELECT count(*)::int AS n FROM (SELECT "userId" FROM "Address" WHERE "isDefault" GROUP BY 1 HAVING count(*) > 1) t`)).rows[0].n, 0);
    await assert.rejects(
      client.query(`INSERT INTO "Address" ("userId","fullName","address","city","postalCode","country","isDefault","updatedAt") VALUES ($1,'Dup Default','12 Dup Street','Cairo','11511','Egypt',true,now())`, [U(1)]),
      /Address_one_default_per_user/,
    );
    await client.query(`INSERT INTO "Address" ("userId","fullName","address","city","postalCode","country","isDefault","updatedAt") VALUES ($1,'Second Home','12 Second Street','Cairo','11511','Egypt',false,now())`, [U(1)]);
    assert.equal((await addressOf(1)).length, 2);
    await client.query(`DELETE FROM "Address" WHERE "userId" = $1 AND "fullName" = 'Second Home'`, [U(1)]);
  });

  it("the re-runnable backfill script is idempotent: running it again changes nothing", async () => {
    const before = await hash(`SELECT * FROM "Address" ORDER BY "userId"`);
    await run(backfillSql);
    await run(backfillSql);
    assert.equal(await hash(`SELECT * FROM "Address" ORDER BY "userId"`), before);
    assert.equal((await client.query(`SELECT count(*)::int AS n FROM "Address"`)).rows[0].n, 12);
  });

  it("re-running the backfill imports a straggler (a legacy address saved after the migration) and never overwrites an address the customer has since edited", async () => {
    await client.query(`UPDATE "Address" SET address = 'EDITED AFTER MIGRATION 1 Street' WHERE "userId" = $1`, [U(1)]);
    await client.query(`INSERT INTO "User" (id, email, name, address, "updatedAt") VALUES ($1, 'straggler@example.test', 'Straggler', $2::json, now())`, [U(99), JSON.stringify(legacy({ fullName: "Late Legacy", address: "99 Late Street" }))]);
    const orders = await orderHash();
    await run(backfillSql);
    assert.equal((await one(99)).address, "99 Late Street");
    assert.equal((await one(99)).isDefault, true);
    assert.equal((await one(1)).address, "EDITED AFTER MIGRATION 1 Street", "an existing address is never overwritten");
    assert.equal((await client.query(`SELECT count(*)::int AS n FROM "Address"`)).rows[0].n, 13);
    assert.equal(await orderHash(), orders);
  });
});
