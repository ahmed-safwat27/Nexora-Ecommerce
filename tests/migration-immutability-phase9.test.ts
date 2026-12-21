// Applied Prisma migrations are immutable: Prisma records each migration's checksum in `_prisma_migrations`, and an edited file
// makes `migrate deploy` / `migrate status` fail on every database that already applied it. Fix mistakes with a NEW migration.
// The manifest holds the SHA-256 of every migration as committed in Phase 8 (32798ee). Migrations added after Phase 8 may be
// appended to the manifest once they are final; existing entries must never change.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const root = path.resolve(__dirname, "..");
const manifest = JSON.parse(readFileSync(path.join(root, "tests/fixtures/phase8-migrations.sha256.json"), "utf8")) as { migrations: Record<string, string> };

describe("Phase 9: applied migrations are immutable", () => {
  it("the manifest covers the 23 Phase 8 migrations", () => {
    assert.equal(Object.keys(manifest.migrations).length, 23);
  });

  for (const [name, expected] of Object.entries(manifest.migrations)) {
    it(`${name} is byte-identical to its Phase 8 version`, () => {
      const file = path.join(root, "prisma/migrations", name, "migration.sql");
      assert.ok(existsSync(file), "migration was removed or renamed");
      assert.equal(createHash("sha256").update(readFileSync(file)).digest("hex"), expected);
    });
  }

  it("no Phase 8 migration directory contains extra files that Prisma would ignore silently", () => {
    for (const name of Object.keys(manifest.migrations)) {
      assert.deepEqual(readdirSync(path.join(root, "prisma/migrations", name)).sort(), ["migration.sql"], name);
    }
  });

  // Track C integration (Phase 9 + AI-2.1 Competition Preview). Track B's three AI migrations were written and applied on an
  // independent line of history, BEFORE Track A's Phase 6-8 migrations existed, so they legitimately sort earlier than the last
  // Phase 8 migration. Applied migrations must never be renamed (Prisma matches `_prisma_migrations` rows by folder name), so the
  // "new ones sort after Phase 8" rule gets an EXPLICIT, pinned exception for exactly these three, whose bytes are checksum-pinned
  // in tests/fixtures/track-b-ai-migrations.sha256.json. Any other migration must still sort after the last Phase 8 migration.
  const trackB = JSON.parse(readFileSync(path.join(root, "tests/fixtures/track-b-ai-migrations.sha256.json"), "utf8")) as { migrations: Record<string, string> };

  it("migrations are applied in lexical order and new ones sort after the last Phase 8 migration (except the pinned Track B AI migrations)", () => {
    const dirs = readdirSync(path.join(root, "prisma/migrations")).filter((d) => /^\d{14}_/.test(d)).sort();
    const last = Object.keys(manifest.migrations).sort().at(-1)!;
    const exempt = Object.keys(trackB.migrations);
    for (const d of dirs.filter((x) => !(x in manifest.migrations) && !exempt.includes(x))) assert.ok(d > last, `${d} must sort after ${last}`);
  });

  it("the Track B AI migrations are exactly the three AI-1/AI-1.1/AI-2 migrations, are not Phase 8 migrations, and are byte-identical to the Track B source", () => {
    assert.deepEqual(Object.keys(trackB.migrations).sort(), ["20261205090000_ai_foundation", "20261206090000_ai_quota_reservations", "20261213090000_ai_anonymous_sessions"].sort());
    for (const [name, expected] of Object.entries(trackB.migrations)) {
      assert.ok(!(name in manifest.migrations), `${name} must not be listed as a Phase 8 migration`);
      const file = path.join(root, "prisma/migrations", name, "migration.sql");
      assert.ok(existsSync(file), "migration was removed or renamed");
      assert.equal(createHash("sha256").update(readFileSync(file)).digest("hex"), expected);
      assert.deepEqual(readdirSync(path.join(root, "prisma/migrations", name)).sort(), ["migration.sql"], name);
    }
  });
});
