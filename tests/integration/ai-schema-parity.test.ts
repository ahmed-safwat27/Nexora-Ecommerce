import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

/**
 * Track B / AI-1 and AI-1.1: parity between the AI models in prisma/schema.prisma and the live database produced by applying the
 * migration history. `prisma migrate diff` needs the schema engine, which is not always available (it was not in the
 * environment this migration was written in), so this test performs the comparison for the AI objects directly:
 * columns, types, nullability, defaults, enums, indexes, unique constraints and foreign keys (including ON DELETE).
 * Run it again after any merge that touches the AI tables or after regenerating the migration.
 */
const databaseUrl = process.env.TEST_DATABASE_URL;
const schema = readFileSync(join(__dirname, "../../prisma/schema.prisma"), "utf8");

type Field = { name: string; type: string; optional: boolean; attrs: string; relation: boolean };
type Model = { name: string; fields: Field[]; blockAttrs: string[] };

function parseModels(): Model[] {
  const models: Model[] = [];
  for (const match of schema.matchAll(/^model (Ai\w+) \{([\s\S]*?)^\}/gm)) {
    const fields: Field[] = [];
    const blockAttrs: string[] = [];
    for (const raw of match[2].split("\n")) {
      const line = raw.replace(/\/\/.*$/, "").trim();
      if (!line) continue;
      if (line.startsWith("@@")) { blockAttrs.push(line); continue; }
      const parsed = /^(\w+)\s+(\w+)(\?|\[\])?\s*(.*)$/.exec(line);
      if (!parsed) continue;
      fields.push({ name: parsed[1], type: parsed[2], optional: parsed[3] === "?", attrs: parsed[4], relation: parsed[3] === "[]" || /@relation/.test(parsed[4]) });
    }
    models.push({ name: match[1], fields, blockAttrs });
  }
  return models;
}

function parseEnums(): Map<string, string[]> {
  const enums = new Map<string, string[]>();
  for (const match of schema.matchAll(/^enum (Ai\w+) \{([\s\S]*?)^\}/gm)) {
    enums.set(match[1], match[2].split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("//")));
  }
  return enums;
}

describe("AI schema parity: prisma/schema.prisma vs the migrated database", { skip: !databaseUrl }, () => {
  let pool: import("pg").Pool;
  const query = async <T,>(text: string, values: unknown[] = []) => (await pool.query(text, values)).rows as T[];

  before(async () => {
    const { Pool } = await import("pg");
    pool = new Pool({ connectionString: databaseUrl, max: 2 });
  });
  after(async () => { await pool?.end(); });

  const models = parseModels();
  const enums = parseEnums();
  const enumNames = new Set(enums.keys());

  it("parses the six AI models (AI-2 added the two anonymous-session models) and four AI enums", () => {
    assert.deepEqual(models.map((m) => m.name).sort(), ["AiAnonMessage", "AiAnonSession", "AiConversation", "AiMessage", "AiQuotaReservation", "AiUsageRecord"]);
    assert.deepEqual([...enumNames].sort(), ["AiAssistant", "AiCallOutcome", "AiMessageRole", "AiUsageKind"]);
  });

  it("enum values and order match", async () => {
    for (const [name, values] of enums) {
      const rows = await query<{ enumlabel: string }>(`SELECT e.enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = $1 ORDER BY e.enumsortorder`, [name]);
      assert.deepEqual(rows.map((r) => r.enumlabel), values, name);
    }
  });

  it("every scalar column matches type, nullability and default presence", async () => {
    for (const model of models) {
      const columns = await query<{ column_name: string; data_type: string; udt_name: string; character_maximum_length: number | null; is_nullable: string; column_default: string | null; datetime_precision: number | null }>(
        `SELECT column_name, data_type, udt_name, character_maximum_length, is_nullable, column_default, datetime_precision FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`, [model.name]);
      const scalars = model.fields.filter((f) => !f.relation);
      assert.deepEqual(columns.map((c) => c.column_name).sort(), scalars.map((f) => f.name).sort(), `${model.name} column set`);
      for (const field of scalars) {
        const column = columns.find((c) => c.column_name === field.name)!;
        const where = `${model.name}.${field.name}`;
        assert.equal(column.is_nullable === "YES", field.optional, `${where} nullability`);
        const varchar = /@db\.VarChar\((\d+)\)/.exec(field.attrs);
        const isUuid = /@db\.Uuid/.test(field.attrs);
        if (enumNames.has(field.type)) assert.equal(column.udt_name, field.type, `${where} enum type`);
        else if (isUuid) assert.equal(column.data_type, "uuid", where);
        else if (varchar) { assert.equal(column.data_type, "character varying", where); assert.equal(column.character_maximum_length, Number(varchar[1]), `${where} length`); }
        else if (/@db\.Char\((\d+)\)/.test(field.attrs)) { const ch = /@db\.Char\((\d+)\)/.exec(field.attrs)!; assert.equal(column.data_type, "character", where); assert.equal(column.character_maximum_length, Number(ch[1]), `${where} length`); }
        else if (field.type === "String") assert.equal(column.data_type, "text", where);
        else if (field.type === "Boolean") assert.equal(column.data_type, "boolean", where);
        else if (field.type === "Int") assert.equal(column.data_type, "integer", where);
        else if (field.type === "DateTime") { assert.equal(column.data_type, "timestamp without time zone", where); assert.equal(column.datetime_precision, 3, `${where} precision`); }
        else assert.fail(`${where}: unmapped type ${field.type}`);
        const hasDefault = /@default\(/.test(field.attrs);
        // @updatedAt is client-side in Prisma: no database default.
        assert.equal(column.column_default !== null, hasDefault, `${where} default presence`);
      }
    }
  });

  it("primary keys, unique constraints and indexes match", async () => {
    for (const model of models) {
      const indexes = await query<{ indexname: string; indexdef: string }>(`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = $1`, [model.name]);
      const byName = new Map(indexes.map((i) => [i.indexname, i.indexdef]));
      assert.ok(byName.has(`${model.name}_pkey`), `${model.name} primary key`);
      const expected: Array<{ name: string; unique: boolean; columns: string[] }> = [];
      for (const attr of model.blockAttrs) {
        const m = /^@@(index|unique)\(\[([^\]]+)\]/.exec(attr);
        if (!m) continue;
        const columns = m[2].split(",").map((c) => c.trim());
        expected.push({ name: `${model.name}_${columns.join("_")}_${m[1] === "unique" ? "key" : "idx"}`, unique: m[1] === "unique", columns });
      }
      // AI-2: a field-level @unique (e.g. AiAnonSession.tokenHash) is a single-column unique index named <Model>_<field>_key.
      for (const field of model.fields) if (!field.relation && /@unique\b/.test(field.attrs)) expected.push({ name: `${model.name}_${field.name}_key`, unique: true, columns: [field.name] });
      assert.equal(indexes.length, expected.length + 1, `${model.name} index count (found ${[...byName.keys()].join(", ")})`);
      for (const index of expected) {
        const def = byName.get(index.name);
        assert.ok(def, `${index.name} exists`);
        assert.equal(/CREATE UNIQUE INDEX/.test(def!), index.unique, `${index.name} uniqueness`);
        // pg_indexes omits quotes around all-lowercase identifiers, so compare with quotes removed.
        const actualColumns = /USING btree \((.*)\)$/.exec(def!)![1].replace(/"/g, "");
        assert.equal(actualColumns, index.columns.join(", "), `${index.name} columns`);
      }
    }
  });

  it("foreign keys match target, columns and ON DELETE action", async () => {
    const deleteCode: Record<string, string> = { Cascade: "c", SetNull: "n", Restrict: "r", NoAction: "a" };
    for (const model of models) {
      const foreign = await query<{ conname: string; confdeltype: string; confupdtype: string; target: string; cols: string[]; tcols: string[] }>(
        `SELECT c.conname, c.confdeltype, c.confupdtype, t.relname AS target,
                ARRAY(SELECT a.attname FROM unnest(c.conkey) k JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k) ::text[] AS cols,
                ARRAY(SELECT a.attname FROM unnest(c.confkey) k JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k) ::text[] AS tcols
         FROM pg_constraint c JOIN pg_class r ON r.oid = c.conrelid JOIN pg_class t ON t.oid = c.confrelid
         WHERE c.contype = 'f' AND r.relname = $1`, [model.name]);
      const relations = model.fields.filter((f) => /@relation\(fields:/.test(f.attrs));
      assert.equal(foreign.length, relations.length, `${model.name} foreign key count`);
      for (const field of relations) {
        const m = /fields: \[(\w+)\], references: \[(\w+)\], onDelete: (\w+)/.exec(field.attrs)!;
        const fk = foreign.find((f) => f.conname === `${model.name}_${m[1]}_fkey`);
        assert.ok(fk, `${model.name}_${m[1]}_fkey exists`);
        assert.equal(fk!.target, field.type);
        assert.deepEqual(fk!.cols, [m[1]]);
        assert.deepEqual(fk!.tcols, [m[2]]);
        assert.equal(fk!.confdeltype, deleteCode[m[3]], `${model.name}.${m[1]} ON DELETE ${m[3]}`);
        assert.equal(fk!.confupdtype, "c", "Prisma default ON UPDATE CASCADE");
      }
    }
  });

  it("the CHECK constraints promised in the schema comment all exist and are validated", async () => {
    const expected = ["AiConversation_messageCount_check", "AiConversation_expiry_check", "AiMessage_seq_check", "AiMessage_content_length_check", "AiUsageRecord_nonnegative_check"];
    for (const name of expected) assert.ok(schema.includes(name), `${name} is documented in schema.prisma`);
    const rows = await query<{ conname: string; convalidated: boolean }>(`SELECT conname, convalidated FROM pg_constraint WHERE contype = 'c' AND conname = ANY($1)`, [expected]);
    assert.deepEqual(rows.map((r) => r.conname).sort(), [...expected].sort());
    assert.ok(rows.every((r) => r.convalidated));
  });

  it("no unexpected AI-prefixed objects exist (tables, types)", async () => {
    const tables = await query<{ table_name: string }>(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE 'Ai%' ORDER BY 1`);
    assert.deepEqual(tables.map((t) => t.table_name), ["AiAnonMessage", "AiAnonSession", "AiConversation", "AiMessage", "AiQuotaReservation", "AiUsageRecord"]);
    const types = await query<{ typname: string }>(`SELECT typname FROM pg_type WHERE typname LIKE 'Ai%' AND typtype = 'e' ORDER BY 1`);
    assert.deepEqual(types.map((t) => t.typname), ["AiAssistant", "AiCallOutcome", "AiMessageRole", "AiUsageKind"]);
  });
});
