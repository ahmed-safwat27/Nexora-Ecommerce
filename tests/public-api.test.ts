import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { consumeRateLimit, RATE_LIMITS } from "../lib/rate-limit";

const root = join(__dirname, "..");
const read = (file: string) => readFileSync(join(root, file), "utf8");
const exportedMethods = (source: string) =>
  [...source.matchAll(/export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g)].map((m) => m[1]).sort();

// These two routes are reachable by signed-out visitors (see lib/auth-utils.ts). Anything
// beyond the single intended method would be a new, unreviewed public surface.
describe("public API routes", () => {
  it("/api/locale exposes only POST", () => {
    assert.deepEqual(exportedMethods(read("app/api/locale/route.ts")), ["POST"]);
  });

  it("/api/search exposes only GET", () => {
    assert.deepEqual(exportedMethods(read("app/api/search/route.ts")), ["GET"]);
  });

  it("both routes keep per-IP rate limiting", () => {
    assert.match(read("app/api/locale/route.ts"), /consumeRateLimit\(`locale:ip:/);
    assert.match(read("app/api/search/route.ts"), /consumeRateLimit\(`search:ip:/);
  });

  it("/api/locale keeps strict validation (JSON only, exact locale allow-list)", () => {
    const source = read("app/api/locale/route.ts");
    assert.match(source, /application\\\/json/);
    assert.match(source, /locale !== 'en' && locale !== 'ar'/);
    assert.match(source, /httpOnly: true/);
    assert.match(source, /sameSite: 'lax'/);
  });

  it("the locale limiter blocks after its configured maximum", () => {
    const key = `test:locale:${Math.random()}`;
    for (let i = 0; i < RATE_LIMITS.LOCALE_PER_IP.max; i++) {
      assert.equal(consumeRateLimit(key, RATE_LIMITS.LOCALE_PER_IP).allowed, true);
    }
    assert.equal(consumeRateLimit(key, RATE_LIMITS.LOCALE_PER_IP).allowed, false);
  });
});

describe("proxy", () => {
  it("still redirects unauthenticated requests to protected routes to sign-in", () => {
    const source = read("proxy.ts");
    assert.match(source, /authRequest\.auth\?\.user/);
    assert.match(source, /\/auth\/signin/);
    assert.match(source, /NextResponse\.redirect\(signInUrl\)/);
  });
});
