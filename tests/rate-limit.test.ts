import assert from "node:assert/strict";
import { describe, it, beforeEach } from "node:test";

import {
  consumeRateLimit,
  __resetRateLimitsForTests,
  type RateLimitConfig,
} from "../lib/rate-limit";

describe("rate limiting", () => {
  beforeEach(() => {
    __resetRateLimitsForTests();
  });

  it("allows requests under the configured max", () => {
    const config: RateLimitConfig = { windowMs: 60_000, max: 3 };
    assert.equal(consumeRateLimit("key-a", config).allowed, true);
    assert.equal(consumeRateLimit("key-a", config).allowed, true);
    assert.equal(consumeRateLimit("key-a", config).allowed, true);
  });

  it("blocks once the max is exceeded within the window", () => {
    const config: RateLimitConfig = { windowMs: 60_000, max: 2 };
    assert.equal(consumeRateLimit("key-b", config).allowed, true);
    assert.equal(consumeRateLimit("key-b", config).allowed, true);
    const third = consumeRateLimit("key-b", config);
    assert.equal(third.allowed, false);
    if (!third.allowed) {
      assert.ok(third.retryAfterSeconds > 0);
    }
  });

  it("tracks separate keys independently (per-IP / per-email isolation)", () => {
    const config: RateLimitConfig = { windowMs: 60_000, max: 1 };
    assert.equal(consumeRateLimit("attacker-ip", config).allowed, true);
    assert.equal(consumeRateLimit("attacker-ip", config).allowed, false);
    // A different key (e.g. a different IP, or the email-based limiter)
    // must not be affected by another key's exhausted bucket.
    assert.equal(consumeRateLimit("victim-email", config).allowed, true);
  });

  it("keeps blocking for blockMs even after the counting window resets", () => {
    const config: RateLimitConfig = { windowMs: 1, max: 1, blockMs: 60_000 };
    assert.equal(consumeRateLimit("key-c", config).allowed, true);
    // Exceed the max — this should set a long block regardless of the
    // short counting window.
    const blocked = consumeRateLimit("key-c", config);
    assert.equal(blocked.allowed, false);
    if (!blocked.allowed) {
      // Block duration should reflect blockMs (60s), not the 1ms window.
      assert.ok(blocked.retryAfterSeconds > 1);
    }
  });

  it("never throws, even under pathological input", () => {
    assert.doesNotThrow(() => {
      consumeRateLimit("", { windowMs: 0, max: 0 });
      consumeRateLimit("key-d", { windowMs: -1, max: -1 });
    });
  });
});
