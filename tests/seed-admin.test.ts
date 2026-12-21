import { describe, it } from "node:test";
import assert from "node:assert/strict";

// The validator lives in lib/dev-admin-seed.ts and has no database dependency, so its tests run in EVERY mode. They used to
// import it through db/seed.ts, the seed SCRIPT, which connects to the database and reads SEED_PASSWORD when it is imported:
// without DATABASE_URL the whole file failed at import time instead of testing anything.
import { getDevSeedPassword } from "../lib/dev-admin-seed";

const seedScriptConfigured = Boolean(process.env.DATABASE_URL && process.env.SEED_PASSWORD);

describe("development seed password", () => {
  it("requires a configured SEED_PASSWORD in development", () => {
    const previous = process.env.SEED_PASSWORD;
    delete process.env.SEED_PASSWORD;

    try {
      assert.throws(() => getDevSeedPassword(), /SEED_PASSWORD/i);
    } finally {
      if (previous !== undefined) {
        process.env.SEED_PASSWORD = previous;
      }
    }
  });

  it("rejects passwords shorter than 12 characters", () => {
    const previous = process.env.SEED_PASSWORD;
    process.env.SEED_PASSWORD = "short";

    try {
      assert.throws(() => getDevSeedPassword(), /at least 12/i);
    } finally {
      if (previous !== undefined) {
        process.env.SEED_PASSWORD = previous;
      } else {
        delete process.env.SEED_PASSWORD;
      }
    }
  });

  // The one thing that really needs configuration: the seed script itself must keep exposing this same validator.
  it("is the validator that the seed script exposes", { skip: seedScriptConfigured ? false : "skipped: importing db/seed needs DATABASE_URL and SEED_PASSWORD" }, async () => {
    const seed = await import("../db/seed");
    assert.equal(seed.getDevSeedPassword, getDevSeedPassword);
  });
});
