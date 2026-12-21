// Phase 4D.1 static guards (no database needed): the rollout scripts, the untouched migration and the
// deployment documentation must keep describing the SAME strategy. The behavior itself is proven against a
// real PostgreSQL in tests/integration/address-rollout-db.test.ts.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const sqlCode = (source: string) => source.replace(/^\s*--.*$/gm, "");
const squash = (source: string) => source.replace(/\s+/g, " ").trim();

const backfill = read("scripts/address-backfill.sql");
const check = read("scripts/address-rollout-check.sql");
const refresh = read("scripts/address-prelaunch-refresh.sql");
const docs = read("docs/address-book.md");
const checkpoint4d = read("CHECKPOINT_PHASE4D.md");
const checkpoint4d1 = read("CHECKPOINT_PHASE4D1.md");

describe("4D.1: the shipped Phase 4D migration is untouched", () => {
  it("migration.sql keeps its Phase 4D checksum (Prisma verifies applied migrations; fix forward, never edit)", () => {
    const sha = createHash("sha256").update(readFileSync(new URL("../prisma/migrations/20261128090000_add_address_book/migration.sql", import.meta.url))).digest("hex");
    assert.equal(sha, "b49633dd409d663be79432b091ef5356fe841833b6d9570f2bf1c7258a5d842d");
  });
});

describe("4D.1: the backfill never overwrites", () => {
  it("is insert-only: no UPDATE, DELETE, upsert or conflict clause, and still skips every user that has an Address row", () => {
    const sql = squash(sqlCode(backfill));
    assert.doesNotMatch(sql, /\bUPDATE\b|\bDELETE\b|\bDROP\b|\bON CONFLICT\b|\bDO UPDATE\b|\bMERGE\b|"Order"/i);
    assert.match(sql, /NOT EXISTS \(SELECT 1 FROM "Address" existing WHERE existing\."userId" = u\."id"\)/);
  });

  it("its header states that it does NOT reconcile and points to the rollout order, instead of promising to pick up rollout writes", () => {
    assert.match(backfill, /does NOT reconcile/);
    assert.match(backfill, /docs\/address-book\.md section 3/);
    assert.match(backfill, /scripts\/address-rollout-check\.sql/);
    assert.doesNotMatch(backfill, /pick up a legacy address that an old app instance saved during the rollout/);
  });
});

describe("4D.1: the rollout gate", () => {
  it("is read-only for application data: it only drops/creates its own TEMP table", () => {
    const sql = squash(sqlCode(check));
    assert.doesNotMatch(sql, /\bINSERT\b|\bUPDATE\b|\bDELETE\b|\bTRUNCATE\b|\bALTER\b|"Order"/i);
    assert.deepEqual([...sql.matchAll(/\bDROP TABLE IF EXISTS ([\w.]+)/g)].map((m) => m[1]), ["pg_temp.address_rollout_findings"]);
    assert.match(sql, /CREATE TEMP TABLE address_rollout_findings AS/);
  });

  it("derives the legacy address exactly like the backfill does (same normalization, validation and column rules)", () => {
    const derivation = (text: string) => {
      const flat = squash(sqlCode(text)).replace(/ AND NOT EXISTS \(SELECT 1 FROM "Address" existing WHERE existing\."userId" = u\."id"\)/, "");
      const from = flat.indexOf("SELECT f.*,");
      const to = flat.indexOf(") c ") + 3;
      assert.ok(from > 0 && to > from, "derivation found");
      const filter = flat.match(/WHERE char_length\(c\."fullName"\).*?char_length\(c\."country"\) BETWEEN 2 AND 100/)?.[0];
      assert.ok(filter, "length filter found");
      return { block: flat.slice(from, to), filter };
    };
    const a = derivation(backfill);
    const b = derivation(check);
    assert.ok(a.block.length > 1200);
    assert.equal(b.block, a.block);
    assert.equal(b.filter, a.filter);
  });

  it("compares every column the backfill writes", () => {
    const sql = squash(sqlCode(check));
    for (const column of ["fullName", "address", "city", "postalCode", "country", "phone", "latitude", "longitude", "formattedAddress", "placeId"]) {
      assert.match(sql, new RegExp(`d\\."${column}"\\s+IS DISTINCT FROM`), column);
    }
  });
});

describe("4D.1: the pre-launch refresh is narrowly guarded", () => {
  it("only deletes from Address, only flagged users, and keeps all three guards", () => {
    const sql = squash(sqlCode(refresh));
    assert.deepEqual([...sql.matchAll(/\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP|ALTER)\b/gi)].map((m) => m[1].toUpperCase()), ["DELETE"]);
    assert.match(sql, /^DELETE FROM "Address" a USING address_rollout_findings s WHERE s\."finding" = 'STALE_DEFAULT_ADDRESS'/);
    assert.match(sql, /a\."isDefault"/);
    assert.match(sql, /a\."updatedAt" = a\."createdAt"/);
    assert.match(sql, /\(SELECT count\(\*\) FROM "Address" x WHERE x\."userId" = a\."userId"\) = 1;$/);
    assert.doesNotMatch(sql, /"User"|"Order"/);
  });
});

describe("4D.1: the deployment documentation describes the chosen strategy, in the safe order", () => {
  const order = (text: string, needles: string[]) => {
    const positions = needles.map((needle) => text.indexOf(needle));
    positions.forEach((position, i) => assert.notEqual(position, -1, `found: ${needles[i]}`));
    assert.deepEqual([...positions].sort((x, y) => x - y), positions, `in this order: ${needles.join(" < ")}`);
  };

  it("docs/address-book.md: drain, then back up, then migrate, then the gate, then start the new application", () => {
    order(docs, [
      "1. **Inventory every process that runs Phase 4C code",
      "2. **Drain.**",
      "3. **Back up the database.**",
      "4. **`npx prisma migrate deploy`.**",
      "5. **Run the read-only gate**",
      "6. **Deploy and start the Phase 4D application",
      "7. **Never start a Phase 4C instance",
    ]);
  });

  it("states the finding, the decision against blind overwrite, and the after-launch rule", () => {
    assert.match(docs, /\*\*The finding\.\*\*/);
    assert.match(docs, /not\*\* changed to overwrite existing rows/);
    assert.match(docs, /stop-and-start deployment for the application, not a rolling one/);
    assert.match(docs, /\*\*After launch\*\*/);
    assert.match(docs, /do \*\*not\*\* run these scripts/);
    assert.doesNotMatch(docs, /3\. Deploy the application\.\s*\n4\. Run `scripts\/address-backfill\.sql` once more/);
    assert.doesNotMatch(docs, /to pick up an address an old app instance saved during the rollout\n/);
  });

  it("the recovery block in the docs is the exact psql session the scripts expect (gate, transaction, refresh, backfill, gate)", () => {
    const block = docs.match(/<<'SQL'\n([\s\S]*?)\nSQL\n```/)?.[1];
    assert.ok(block, "recovery block found");
    assert.deepEqual(block.split("\n"), [
      "\\i scripts/address-rollout-check.sql", "BEGIN;", "\\i scripts/address-prelaunch-refresh.sql",
      "\\i scripts/address-backfill.sql", "COMMIT;", "\\i scripts/address-rollout-check.sql",
    ]);
  });

  it("the Phase 4D checkpoint and the 4D.1 checkpoint carry the same deployment order and no longer promise the unsafe one", () => {
    const section = (text: string, heading: string) => { const at = text.indexOf(heading); assert.notEqual(at, -1, heading); return text.slice(at); };
    for (const text of [section(checkpoint4d, "## Migration and rollback note"), section(checkpoint4d1, "## Deployment procedure (corrected)")]) {
      order(text, ["drain", "migrate deploy", "address-rollout-check.sql", "Phase 4D application"]);
    }
    for (const text of [checkpoint4d, checkpoint4d1]) {
      assert.doesNotMatch(text, /deploy the app, run\s+`scripts\/address-backfill\.sql` once more/);
    }
    assert.match(checkpoint4d, /Phase 4D\.1/);
  });

  it("the general release docs point at the address-book rollout order instead of a plain migrate-then-start sequence", () => {
    assert.match(read("docs/release-readiness.md"), /docs\/address-book\.md/);
    assert.match(read("README.md"), /docs\/address-book\.md/);
  });
});
