// Phase 4D.1: rolling-deployment safety of the legacy "User"."address" -> "Address" migration,
// verified against a REAL PostgreSQL. Nothing is mocked.
//
// THE HAZARD (reproduced in section A): a customer's legacy address is migrated into "Address"; a still-running
// Phase 4C application instance then writes a NEWER address into "User"."address"; the post-deployment backfill
// runs again and SKIPS that customer because an "Address" row exists; the new application keeps reading the
// stale "Address" row.
//
// THE DECISION (docs/address-book.md section 3): the backfill is not made to overwrite anything. Nothing in
// the database can tell a stale copy of an older legacy value apart from an address the customer edited in the
// new application. Instead every Phase 4C instance is stopped BEFORE the migration (whose backfill then sees
// the final legacy values) and stays stopped. Sections B to E prove that sequence, the read-only gate that
// verifies it, the protection of new-application addresses, and the guarded pre-launch recovery.
//
// Each scenario builds its own private schema inside TEST_DATABASE_URL, replays every migration that existed
// before Phase 4D, seeds users, then applies the Phase 4D migration SQL exactly as written. It needs CREATE
// SCHEMA permission only and drops its schemas afterwards. Skipped (not failed) when TEST_DATABASE_URL is unset.
// Section F uses the real data layer (getSavedAddress) against the migrated test database.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { after, describe, it } from "node:test";

const databaseUrl = process.env.TEST_DATABASE_URL;
const ROOT = path.resolve(__dirname, "../..");
const MIGRATIONS = path.join(ROOT, "prisma/migrations");
const PHASE_4D = "20261128090000_add_address_book";
const sqlFile = (name: string) => readFileSync(path.join(ROOT, "scripts", name), "utf8");
const BACKFILL = sqlFile("address-backfill.sql");
const CHECK = sqlFile("address-rollout-check.sql");
const REFRESH = sqlFile("address-prelaunch-refresh.sql");

const U = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const legacy = (over: Record<string, unknown> = {}) => ({
  fullName: "Nora Ali", address: "12 Tahrir St, Apt 5", city: "Cairo", postalCode: "11511", country: "Egypt", ...over,
});
const L1 = legacy({ address: "1 First Street" });
const L2 = legacy({ address: "2 Newer Street", phone: "+201001234567" });
const L3 = legacy({ address: "3 Newest Street", latitude: 30.0444, longitude: 31.2357, formattedAddress: "3 Newest Street, Cairo", placeId: "ChIJnewest" });

interface AddressRow { id: string; address: string; phone: string | null; latitude: number | null; isDefault: boolean; createdAt: Date; updatedAt: Date; label: string | null }
interface Db {
  client: import("pg").Client;
  run(sql: string): Promise<void>;
  q<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  user(n: number, address: unknown | null): Promise<unknown>;
  oldInstanceWrites(n: number, address: unknown): Promise<unknown>;
  order(n: number): Promise<unknown>;
  applyPhase4D(): Promise<void>;
  addresses(n: number): Promise<AddressRow[]>;
  streets(n: number): Promise<string[]>;
  legacyStreet(n: number): Promise<string | null>;
  fingerprint(): Promise<string>;
  check(): Promise<{ notMigrated: number; stale: number; flagged: { n: number; finding: string }[] }>;
  close(): Promise<void>;
}
const databases: Db[] = [];

/** A private schema holding every migration that existed before Phase 4D. */
async function createDb(): Promise<Db> {
  const { Client } = await import("pg");
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  const schema = `rollout_${randomBytes(5).toString("hex")}`;
  const run = async (sql: string) => { await client.query(sql); };
  await run(`CREATE SCHEMA "${schema}"`);
  await run(`SET search_path TO "${schema}"`);
  const folders = readdirSync(MIGRATIONS, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  // Phase 6/6.1/7/8 (Track A) and AI-1/AI-1.1/AI-2 (Track B) add additive migrations AFTER Phase 4D. Any other migration after 4D
  // still fails this guard, so "nothing but the known Track A and Track B migrations follows Phase 4D" stays enforced
  // (sorted lexicographically; Phase 9 and AI-2.1 added none).
  assert.deepEqual(folders.slice(folders.indexOf(PHASE_4D)), [PHASE_4D, "20261205090000_ai_foundation", "20261206090000_ai_quota_reservations", "20261213090000_ai_anonymous_sessions", "20261213090000_payment_reconciliation_and_refunds", "20261215090000_refund_recording_operations", "20261215091000_reconciliation_note_checks", "20261216090000_notification_types", "20261216091000_notification_infrastructure", "20261217090000_support_types", "20261217091000_support_customer_conversations"], "only the known Track A and Track B migrations follow Phase 4D");
  for (const folder of folders.filter((name) => name < PHASE_4D)) await run(readFileSync(path.join(MIGRATIONS, folder, "migration.sql"), "utf8"));

  const db: Db = {
    client,
    run,
    q: async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await client.query(sql, params)).rows as T[],
    /** Insert a customer with a legacy address, exactly the column a Phase 4C instance wrote. */
    user: async (n: number, address: unknown | null) =>
      client.query(`INSERT INTO "User" (id, email, name, address, "updatedAt") VALUES ($1, $2, $3, $4::json, now())`, [U(n), `rollout-${n}@example.test`, `Rollout ${n}`, address === null ? null : JSON.stringify(address)]),
    /** What a Phase 4C instance did on every profile save and every order: replace "User"."address". */
    oldInstanceWrites: async (n: number, address: unknown) =>
      client.query(`UPDATE "User" SET address = $2::json, "updatedAt" = now() WHERE id = $1`, [U(n), JSON.stringify(address)]),
    order: async (n: number) =>
      client.query(
        `INSERT INTO "Order" (id, "orderNumber", "checkoutKey", "userId", "shippingAddress", "paymentMethod", "shippingMethod", currency, subtotal, "discountPrice", "shippingPrice", "taxPrice", "totalPrice", status, "updatedAt")
         VALUES (gen_random_uuid(), $1, $2, $3, $4::json, 'COD', 'STANDARD', 'EGP', 100, 0, 75, 0, 175, 'PENDING', now())`,
        [`ROL-${n}`, `rol-key-${n}`, U(n), JSON.stringify({ fullName: "SNAPSHOT", address: `SNAPSHOT STREET ${n}`, city: "Cairo", postalCode: "11511", country: "Egypt" })],
      ),
    applyPhase4D: () => run(readFileSync(path.join(MIGRATIONS, PHASE_4D, "migration.sql"), "utf8")),
    addresses: (n: number) => db.q<{ id: string; address: string; phone: string | null; latitude: number | null; isDefault: boolean; createdAt: Date; updatedAt: Date; label: string | null }>(
      `SELECT * FROM "Address" WHERE "userId" = $1 ORDER BY "createdAt", id`, [U(n)]),
    streets: async (n: number) => (await db.addresses(n)).map((a) => a.address),
    legacyStreet: async (n: number) => (await db.q<{ a: { address?: string } | null }>(`SELECT address AS a FROM "User" WHERE id = $1`, [U(n)]))[0].a?.address ?? null,
    /** Everything the gate must never change. */
    fingerprint: async () => {
      const digest = createHash("md5");
      for (const sql of [`SELECT id, address::text AS a, name FROM "User" ORDER BY id`, `SELECT * FROM "Address" ORDER BY id`, `SELECT id, "shippingAddress"::text AS s FROM "Order" ORDER BY id`]) {
        digest.update(JSON.stringify((await client.query(sql)).rows));
      }
      return digest.digest("hex");
    },
    /** Run the read-only gate; returns its two counts and the flagged users. */
    check: async () => {
      await run(CHECK);
      const counts = (await db.q<{ nm: string; st: string }>(`SELECT count(*) FILTER (WHERE finding = 'NOT_MIGRATED')::text AS nm, count(*) FILTER (WHERE finding = 'STALE_DEFAULT_ADDRESS')::text AS st FROM address_rollout_findings`))[0];
      const flagged = (await db.q<{ n: number; finding: string }>(`SELECT right("userId"::text, 12)::int AS n, finding FROM address_rollout_findings ORDER BY 1`));
      return { notMigrated: Number(counts.nm), stale: Number(counts.st), flagged };
    },
    close: async () => {
      await run(`SET search_path TO public`).catch(() => undefined);
      await run(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`).catch(() => undefined);
      await client.end().catch(() => undefined);
    },
  };
  databases.push(db);
  return db;
}

describe("Phase 4D.1 rolling-deploy safety of the address migration (real PostgreSQL)", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, () => {
  after(async () => { for (const db of databases) await db.close(); });

  /* ===================================================================== A. THE HAZARD, REPRODUCED */
  describe("A. reproduction: legacy address changes after the customer was already migrated", () => {
    it("the exact scenario: migrate, an old instance saves a newer legacy address, the backfill re-runs, the Address row stays stale", async () => {
      const db = await createDb();
      await db.user(1, L1);
      await db.applyPhase4D();                                           // 1. legacy address migrated into Address
      assert.deepEqual(await db.streets(1), ["1 First Street"]);

      await db.oldInstanceWrites(1, L2);                                 // 2. Phase 4C instance writes a newer legacy address
      assert.equal(await db.legacyStreet(1), "2 Newer Street");

      await db.run(BACKFILL);                                            // 3. post-deployment backfill runs again
      await db.run(BACKFILL);

      // 4. The customer is skipped (an Address row exists) ...
      assert.deepEqual(await db.streets(1), ["1 First Street"], "STILL the stale row: this is the hazard, the backfill is insert-only");
      // 5. ... so the new application, which prefers the Address row, serves the stale address (see F for the real reader).
      assert.equal((await db.addresses(1)).length, 1);
    });

    it("the existing straggler case is different and stays handled: a user with NO Address row is imported", async () => {
      const db = await createDb();
      await db.applyPhase4D();
      await db.user(2, L2);                                              // legacy address saved after the migration, no Address row yet
      await db.run(BACKFILL);
      assert.deepEqual(await db.streets(2), ["2 Newer Street"]);
    });
  });

  /* ===================================================================== B. THE GATE */
  describe("B. scripts/address-rollout-check.sql detects the hazard without changing anything", () => {
    it("flags the stale default address and the un-migrated user, ignores users in sync and unmigratable legacy values", async () => {
      const db = await createDb();
      await db.user(1, L1);                                              // will go stale
      await db.user(2, L2);                                              // stays in sync
      await db.user(3, null);                                            // no legacy address
      await db.user(4, { fullName: "A", address: "x", city: "C", postalCode: "1", country: "E" }); // not migratable
      await db.user(5, ["not", "an", "address"]);                        // not an object
      await db.applyPhase4D();
      await db.oldInstanceWrites(1, L3);                                 // old instance writes after the migration
      await db.user(6, L2);                                              // legacy-only straggler, no Address row

      const before = await db.fingerprint();
      const report = await db.check();
      assert.deepEqual(report.flagged, [{ n: 1, finding: "STALE_DEFAULT_ADDRESS" }, { n: 6, finding: "NOT_MIGRATED" }]);
      assert.deepEqual([report.notMigrated, report.stale], [1, 1]);
      assert.equal(await db.fingerprint(), before, "the gate is read-only: no User, Address or Order row changed");
    });

    it("detects a change in ANY migrated column: phone, pin, map metadata", async () => {
      const db = await createDb();
      for (const n of [1, 2, 3, 4]) await db.user(n, L1);
      await db.applyPhase4D();
      await db.oldInstanceWrites(1, { ...L1, phone: "+201001234567" });                 // phone added
      await db.oldInstanceWrites(2, { ...L1, latitude: 30.05, longitude: 31.24 });      // pin added
      await db.oldInstanceWrites(3, { ...L1, city: "Giza" });                           // text changed
      // user 4 unchanged, and user 5 differs only in whitespace/outside-the-box data the backfill normalizes away
      await db.user(5, legacy({ fullName: "  Padded  ", city: " Cairo ", latitude: 48.8, longitude: 2.3 }));
      await db.run(BACKFILL);                                           // user 5 migrated normalized (trimmed, pin dropped)
      const report = await db.check();
      assert.deepEqual(report.flagged.map((f) => f.n), [1, 2, 3], "changed users flagged; unchanged and merely-normalized users are not");
    });

    it("reports zero for every user right after a clean migration, and a fresh session starts without findings", async () => {
      const db = await createDb();
      for (let n = 1; n <= 5; n++) await db.user(n, legacy({ address: `${n} Clean Street` }));
      await db.applyPhase4D();
      assert.deepEqual(await db.check().then((r) => [r.notMigrated, r.stale]), [0, 0]);
      await db.run(`DROP TABLE address_rollout_findings`);
      await assert.rejects(db.run(`SELECT 1 FROM address_rollout_findings`), /does not exist/);
    });

    it("is re-runnable in one session (drops and rebuilds its temp table)", async () => {
      const db = await createDb();
      await db.user(1, L1);
      await db.applyPhase4D();
      await db.check();
      await db.oldInstanceWrites(1, L2);
      assert.equal((await db.check()).stale, 1);
    });
  });

  /* ===================================================================== C. THE CHOSEN SEQUENCE */
  describe("C. the chosen strategy: drain every Phase 4C instance, THEN migrate, THEN verify, THEN open traffic", () => {
    it("all legacy writes made while old instances still ran (before the drain) are captured by the migration's own backfill", async () => {
      const db = await createDb();
      await db.user(1, L1);
      await db.user(2, L1);
      await db.order(1);
      // Phase 4C instances keep serving and keep rewriting the legacy column until the drain completes ...
      await db.oldInstanceWrites(1, L2);
      await db.oldInstanceWrites(1, L3);
      await db.oldInstanceWrites(2, L2);
      // ... drain complete: no instance writes any more. NOW the migration runs.
      const orders = (await db.q(`SELECT id, "shippingAddress"::text AS s FROM "Order"`));
      await db.applyPhase4D();

      assert.deepEqual(await db.streets(1), ["3 Newest Street"], "the migrated row is the LATEST legacy value, not an older one");
      assert.deepEqual(await db.streets(2), ["2 Newer Street"]);
      const pinned = (await db.addresses(1))[0];
      assert.deepEqual([pinned.latitude, pinned.isDefault, pinned.label], [30.0444, true, null]);

      const report = await db.check();
      assert.deepEqual([report.notMigrated, report.stale], [0, 0], "the gate passes");
      const beforeRerun = await db.fingerprint();
      await db.run(BACKFILL);
      assert.equal(await db.fingerprint(), beforeRerun, "the insert-only backfill is a no-op afterwards");
      assert.deepEqual(await db.q(`SELECT id, "shippingAddress"::text AS s FROM "Order"`), orders, "order snapshots untouched");
      assert.equal(await db.legacyStreet(1), "3 Newest Street", "the legacy column is never modified");
    });

    it("the migration file itself still performs the whole backfill (the drained migration needs no second step)", async () => {
      const db = await createDb();
      for (let n = 1; n <= 3; n++) await db.user(n, legacy({ address: `${n} Only Street` }));
      const notices: string[] = [];
      db.client.on("notice", (m) => { notices.push(m.message ?? ""); });
      await db.applyPhase4D();
      assert.equal((await db.q(`SELECT count(*)::int AS n FROM "Address"`))[0].n, 3);
      assert.match(notices.join("|"), /3 legacy address object\(s\) found, 3 address row\(s\) now in "Address", 0 left only/);
    });
  });

  /* ===================================================================== D. NEW-APP ADDRESSES ARE PROTECTED */
  describe("D. an address edited or created in the new application is never overwritten", () => {
    async function liveAddressBook() {
      const db = await createDb();
      await db.user(1, L1);   // edited in the new app
      await db.user(2, L1);   // added a second address in the new app
      await db.user(3, L1);   // untouched in the new app
      await db.applyPhase4D();
      // New application is live. Customer 1 edits their default address; customer 2 adds a second one.
      await db.run(`UPDATE "Address" SET address = 'EDITED IN NEW APP', "updatedAt" = now() + interval '5 minutes' WHERE "userId" = '${U(1)}'`);
      await db.run(`INSERT INTO "Address" ("userId","fullName","address","city","postalCode","country","isDefault","updatedAt") VALUES ('${U(2)}','Nora Ali','WORK ADDRESS FROM NEW APP','Cairo','11511','Egypt',false, now() + interval '5 minutes')`);
      return db;
    }

    it("re-running the backfill, even after an old instance was wrongly restarted and wrote legacy again, changes nothing", async () => {
      const db = await liveAddressBook();
      await db.oldInstanceWrites(1, L3);
      await db.oldInstanceWrites(2, L3);
      await db.oldInstanceWrites(3, L3);
      const before = await db.fingerprint();
      await db.run(BACKFILL);
      await db.run(BACKFILL);
      assert.equal(await db.fingerprint(), before);
      assert.deepEqual(await db.streets(1), ["EDITED IN NEW APP"]);
      assert.deepEqual((await db.streets(2)).sort(), ["1 First Street", "WORK ADDRESS FROM NEW APP"]);
    });

    it("the guarded refresh deletes nothing of a new-app edit or a multi-address book, even when the gate (wrongly run after launch) flags them", async () => {
      const db = await liveAddressBook();
      await db.oldInstanceWrites(1, L3);
      await db.oldInstanceWrites(2, L3);
      await db.check();
      const flagged = (await db.q<{ n: number }>(`SELECT right("userId"::text, 12)::int AS n FROM address_rollout_findings WHERE finding = 'STALE_DEFAULT_ADDRESS' ORDER BY 1`)).map((r) => r.n);
      assert.deepEqual(flagged, [1, 2], "after launch the gate cannot tell: that is why it is documented as pre-launch only");

      const before = await db.fingerprint();
      await db.run("BEGIN");
      await db.run(REFRESH);
      await db.run(BACKFILL);
      await db.run("COMMIT");
      assert.equal(await db.fingerprint(), before, "nothing changed: the edited row (updatedAt moved) and the two-address book are protected");
      assert.deepEqual(await db.streets(1), ["EDITED IN NEW APP"]);
      assert.equal((await db.addresses(2)).length, 2);
    });

    it("user 3, never touched in the new app, is the only one the refresh is allowed to rebuild", async () => {
      const db = await liveAddressBook();
      await db.oldInstanceWrites(3, L3);
      await db.check();
      await db.run("BEGIN"); await db.run(REFRESH); await db.run(BACKFILL); await db.run("COMMIT");
      assert.deepEqual(await db.streets(3), ["3 Newest Street"]);
      assert.deepEqual(await db.streets(1), ["EDITED IN NEW APP"]);
    });
  });

  /* ===================================================================== E. GUARDED PRE-LAUNCH RECOVERY */
  describe("E. recovery when the gate fails before the new application ever ran", () => {
    it("rebuilds exactly the stale users from their current legacy value, and nobody else", async () => {
      const db = await createDb();
      for (let n = 1; n <= 4; n++) await db.user(n, legacy({ address: `${n} Original Street` }));
      await db.order(1);
      await db.applyPhase4D();
      const idBefore = (n: number) => db.addresses(n).then((rows) => rows[0].id);
      const untouched = [await idBefore(2), await idBefore(3), await idBefore(4)];
      await db.oldInstanceWrites(1, L3);                                  // the straggler the drain missed
      await db.user(7, L2);                                               // plus one with no Address row

      assert.deepEqual(await db.check().then((r) => [r.notMigrated, r.stale]), [1, 1]);
      const orders = await db.q(`SELECT id, "shippingAddress"::text AS s FROM "Order"`);
      const legacyBefore = await db.q(`SELECT id, address::text AS a FROM "User" ORDER BY id`);

      await db.run("BEGIN"); await db.run(REFRESH); await db.run(BACKFILL); await db.run("COMMIT");

      assert.deepEqual(await db.streets(1), ["3 Newest Street"], "stale row rebuilt from the current legacy value");
      assert.equal((await db.addresses(1))[0].isDefault, true);
      assert.deepEqual(await db.streets(7), ["2 Newer Street"], "the un-migrated user was imported by the insert-only backfill");
      assert.deepEqual([await idBefore(2), await idBefore(3), await idBefore(4)], untouched, "users in sync keep their very same rows");
      assert.deepEqual(await db.check().then((r) => [r.notMigrated, r.stale]), [0, 0]);
      assert.deepEqual(await db.q(`SELECT id, "shippingAddress"::text AS s FROM "Order"`), orders);
      assert.deepEqual(await db.q(`SELECT id, address::text AS a FROM "User" ORDER BY id`), legacyBefore, "legacy column untouched");
    });

    it("is atomic: a failing backfill rolls the delete back, so no customer is left without an address", async () => {
      const db = await createDb();
      await db.user(1, L1);
      await db.applyPhase4D();
      await db.oldInstanceWrites(1, L2);
      await db.check();
      await db.run("BEGIN");
      await db.run(REFRESH);
      assert.equal((await db.addresses(1)).length, 0, "inside the transaction the stale row is gone");
      await assert.rejects(db.run(`INSERT INTO "Address" ("userId") VALUES ('${U(1)}')`));   // any failure aborts the transaction
      await db.run("ROLLBACK");
      assert.deepEqual(await db.streets(1), ["1 First Street"], "rolled back: nothing lost");
    });

    it("fails closed without the gate run in the same session (no findings table, nothing deleted)", async () => {
      const db = await createDb();
      await db.user(1, L1);
      await db.applyPhase4D();
      await db.oldInstanceWrites(1, L2);
      const before = await db.fingerprint();
      await assert.rejects(db.run(REFRESH), /address_rollout_findings/);
      assert.equal(await db.fingerprint(), before);
    });

    it("keeps every database rule while rebuilding: one default per user, constraints enforced", async () => {
      const db = await createDb();
      await db.user(1, L1);
      await db.applyPhase4D();
      await db.oldInstanceWrites(1, L3);
      await db.check();
      await db.run("BEGIN"); await db.run(REFRESH); await db.run(BACKFILL); await db.run("COMMIT");
      assert.equal((await db.q(`SELECT count(*)::int AS n FROM "Address" WHERE "isDefault" AND "userId" = $1`, [U(1)]))[0].n, 1);
      await assert.rejects(db.run(`INSERT INTO "Address" ("userId","fullName","address","city","postalCode","country","isDefault","updatedAt") VALUES ('${U(1)}','Dup','1 Dup Street','Cairo','11511','Egypt',true,now())`), /Address_one_default_per_user/);
    });
  });
});

/* ===================================================================== F. THE REAL READER */
describe("F. the real data layer serves the stale row to the new application (why the rollout order matters)", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, () => {
  it("getSavedAddress prefers the Address row, so a newer legacy value is invisible once the customer is migrated", async () => {
    process.env.DATABASE_URL = databaseUrl;
    const req = createRequire(__filename);
    req.cache[req.resolve("server-only")] = { id: "server-only", filename: "server-only", loaded: true, exports: {} } as never;
    const [{ Pool }, { PrismaPg }, { PrismaClient }, book] = await Promise.all([
      import("pg"), import("@prisma/adapter-pg"), import("../../lib/generated/prisma/client"), import("../../lib/addresses/address-book"),
    ]);
    const pool = new Pool({ connectionString: databaseUrl, max: 2 });
    const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    const email = `rollout-reader-${randomUUID().slice(0, 8)}@example.test`;
    try {
      const user = await prisma.user.create({ data: { email, name: "Reader", address: L1 as never } });
      // 1. migrated: an Address row from the legacy value (what the migration's backfill produces)
      await prisma.address.create({ data: { userId: user.id, fullName: "Nora Ali", address: "1 First Street", city: "Cairo", postalCode: "11511", country: "Egypt", isDefault: true } });
      assert.equal((await book.getSavedAddress(user.id))?.address, "1 First Street");
      // 2. an old instance writes a newer legacy address
      await prisma.user.update({ where: { id: user.id }, data: { address: L2 as never } });
      // 3. the new application keeps reading the stale Address row
      assert.equal((await book.getSavedAddress(user.id))?.address, "1 First Street");
      // ... and only a customer with NO Address rows ever falls back to legacy (the unchanged, preserved fallback)
      await prisma.address.deleteMany({ where: { userId: user.id } });
      assert.equal((await book.getSavedAddress(user.id))?.address, "2 Newer Street");
    } finally {
      await prisma.user.deleteMany({ where: { email } });
      await prisma.$disconnect();
      await pool.end();
    }
  });
});
