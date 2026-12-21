// Phase 9 / C2: schema.prisma must describe the database the migrations actually build. A mismatch is "drift": the next
// `prisma migrate dev` / `migrate diff` would emit a DROP DEFAULT, a lossy json<->jsonb conversion or a DROP INDEX against live
// data. This test derives its expectations from schema.prisma itself (not from a hand-written list), so any future drift fails.
//
// It checks, against a database that has had ALL migrations applied:
//   - every `@updatedAt` column: a database default exists exactly when the schema says `@default(now())`
//   - every Json column: `@db.Json` => json, otherwise (`@db.JsonB` / no attribute) => jsonb
//   - every index/unique constraint the schema declares exists under the name Prisma would use
//   - the eight findings carried over from the AI-2.1 investigation, by name
// It is NOT a replacement for `prisma migrate diff` with the official schema engine (unavailable in this environment).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Pool } from "pg";

const databaseUrl = process.env.TEST_DATABASE_URL;
const schema = readFileSync(path.resolve(__dirname, "../../prisma/schema.prisma"), "utf8");

type Field = { name: string; type: string; attrs: string };
type Model = { name: string; table: string; fields: Field[]; blockAttrs: string[] };

function parseModels(): Model[] {
  const models: Model[] = [];
  for (const m of schema.matchAll(/^model (\w+) \{\n([\s\S]*?)^\}/gm)) {
    const fields: Field[] = [];
    const blockAttrs: string[] = [];
    for (const raw of m[2].split("\n")) {
      const line = raw.replace(/\/\/.*$/, "").trim();
      if (!line) continue;
      if (line.startsWith("@@")) { blockAttrs.push(line); continue; }
      const f = line.match(/^(\w+)\s+([\w]+)(\[\]|\?)?\s*(.*)$/);
      if (f) fields.push({ name: f[1], type: f[2] + (f[3] ?? ""), attrs: f[4] });
    }
    const mapped = blockAttrs.map((a) => a.match(/^@@map\("([^"]+)"\)/)?.[1]).find(Boolean);
    models.push({ name: m[1], table: mapped ?? m[1], fields, blockAttrs });
  }
  return models;
}

const cols = (list: string) => list.split(",").map((c) => c.trim().replace(/\(.*$/, ""));

describe("Phase 9 schema.prisma <-> PostgreSQL catalog alignment (real PostgreSQL)", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, () => {
  let pool: Pool;
  const models = parseModels();

  before(() => { pool = new Pool({ connectionString: databaseUrl, max: 2 }); });
  after(async () => { await pool.end(); });

  it("parses the schema (sanity)", () => {
    assert.ok(models.length >= 20, `models: ${models.length}`);
  });

  it("every @updatedAt column has a database default exactly when the schema declares @default(now())", async () => {
    const checked: string[] = [];
    for (const model of models) {
      for (const f of model.fields.filter((x) => /@updatedAt\b/.test(x.attrs))) {
        const { rows } = await pool.query(`SELECT column_default FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND column_name=$2`, [model.table, f.name]);
        assert.equal(rows.length, 1, `${model.table}.${f.name} missing`);
        const schemaHasDefault = /@default\(now\(\)\)/.test(f.attrs);
        const dbHasDefault = rows[0].column_default !== null;
        assert.equal(dbHasDefault, schemaHasDefault, `${model.table}.${f.name}: schema default=${schemaHasDefault}, database default=${rows[0].column_default}`);
        if (schemaHasDefault) assert.match(String(rows[0].column_default), /CURRENT_TIMESTAMP|now\(\)/i);
        checked.push(`${model.table}.${f.name}`);
      }
    }
    assert.ok(checked.length >= 10, `only checked ${checked.length}`);
  });

  it("every Json column has the database type the schema asks for (@db.Json => json, otherwise jsonb)", async () => {
    let n = 0;
    for (const model of models) {
      for (const f of model.fields.filter((x) => /^Json(\[\]|\?)?$/.test(x.type))) {
        const { rows } = await pool.query(`SELECT udt_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND column_name=$2`, [model.table, f.name]);
        assert.equal(rows.length, 1, `${model.table}.${f.name} missing`);
        const expected = /@db\.Json\b(?!B)/.test(f.attrs) ? "json" : "jsonb";
        assert.equal(rows[0].udt_name === "_json" ? "json" : rows[0].udt_name === "_jsonb" ? "jsonb" : rows[0].udt_name, expected, `${model.table}.${f.name}`);
        n++;
      }
    }
    assert.ok(n >= 5, `only checked ${n} Json columns`);
  });

  it("every index and unique constraint the schema declares exists in the database under Prisma's name", async () => {
    const { rows } = await pool.query(`SELECT indexname FROM pg_indexes WHERE schemaname='public'`);
    const existing = new Set(rows.map((r) => r.indexname as string));
    const missing: string[] = [];
    let n = 0;
    for (const model of models) {
      for (const a of model.blockAttrs.filter((x) => /^@@(index|unique)\(/.test(x))) {
        const kind = a.startsWith("@@unique") ? "key" : "idx";
        const list = a.match(/\[([^\]]+)\]/)![1];
        const map = a.match(/map:\s*"([^"]+)"/)?.[1];
        const expected = map ?? `${model.table}_${cols(list).join("_")}_${kind}`;
        n++;
        if (!existing.has(expected)) missing.push(`${model.table}: ${expected}`);
      }
      for (const f of model.fields.filter((x) => /@unique\b/.test(x.attrs))) {
        const expected = f.attrs.match(/@unique\([^)]*map:\s*"([^"]+)"/)?.[1] ?? `${model.table}_${f.name}_key`;
        n++;
        if (!existing.has(expected)) missing.push(`${model.table}: ${expected}`);
      }
    }
    assert.deepEqual(missing, []);
    assert.ok(n >= 20, `only checked ${n} indexes`);
  });

  describe("the eight findings carried over from the AI-2.1 investigation", () => {
    it("1-2: Cart_userId_idx and Cart_sessionCartId_idx exist and are declared in the schema", async () => {
      const cart = models.find((m) => m.name === "Cart")!;
      assert.ok(cart.blockAttrs.some((a) => /@@index\(\[userId\], map: "Cart_userId_idx"\)/.test(a)));
      assert.ok(cart.blockAttrs.some((a) => /@@index\(\[sessionCartId\], map: "Cart_sessionCartId_idx"\)/.test(a)));
      const { rows } = await pool.query(`SELECT indexname FROM pg_indexes WHERE tablename='Cart' AND indexname IN ('Cart_userId_idx','Cart_sessionCartId_idx')`);
      assert.equal(rows.length, 2);
    });

    it("1-2 (safety): the unique indexes that make the plain ones redundant are still present", async () => {
      const { rows } = await pool.query(`SELECT indexname FROM pg_indexes WHERE tablename='Cart' AND indexname IN ('cart_user_id_key','cart_session_cart_id_key')`);
      assert.equal(rows.length, 2);
    });

    it("3: AdminAuditEvent.metadata is jsonb in the database and @db.JsonB in the schema", async () => {
      const f = models.find((m) => m.name === "AdminAuditEvent")!.fields.find((x) => x.name === "metadata")!;
      assert.match(f.attrs, /@db\.JsonB/);
      const { rows } = await pool.query(`SELECT udt_name FROM information_schema.columns WHERE table_name='AdminAuditEvent' AND column_name='metadata'`);
      assert.equal(rows[0].udt_name, "jsonb");
    });

    for (const table of ["Category", "Coupon", "Payment", "Product", "ProductVariant"]) {
      it(`4-8: ${table}.updatedAt keeps DEFAULT CURRENT_TIMESTAMP (raw SQL inserts rely on it) and the schema says so`, async () => {
        const f = models.find((m) => m.name === table)!.fields.find((x) => x.name === "updatedAt")!;
        assert.match(f.attrs, /@default\(now\(\)\)\s+@updatedAt/);
        const { rows } = await pool.query(`SELECT column_default, is_nullable FROM information_schema.columns WHERE table_name=$1 AND column_name='updatedAt'`, [table]);
        assert.match(String(rows[0].column_default), /CURRENT_TIMESTAMP/);
        assert.equal(rows[0].is_nullable, "NO");
      });
    }
  });
});
