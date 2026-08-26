import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { getDevSeedPassword } from "../db/seed";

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
});
