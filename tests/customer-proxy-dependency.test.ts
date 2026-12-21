import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isPublicStorefrontPath } from "../lib/auth-utils";

/**
 * TRACK A DEPENDENCY AI2-T1 (documented, deliberately NOT implemented in Track B).
 *
 * `proxy.ts` redirects every signed-out request to /auth/signin unless `isPublicStorefrontPath` (lib/auth-utils.ts, Track A) allows the path.
 * The anonymous Customer AI lives at the three exact paths below, so until Track A's allow-list admits them an anonymous visitor cannot
 * reach the anonymous assistant even with every flag on (verified against a production build: 307 -> /auth/signin). That is the SAFE default and
 * is why nothing is exposed today.
 *
 * AT INTEGRATION (Track C), add exactly these three EXACT-match entries to `isPublicStorefrontPath`, with their own tests, then flip the
 * expectations below to `true`. Do not add a prefix match: `/api/ai/customer/*` and `/api/ai/admin/*` must stay behind sign-in.
 */
const ANONYMOUS_AI_PATHS = ["/assistant", "/api/ai/public/chat", "/api/ai/public/session"] as const;

describe("AI-2 anonymous routes vs the Track A proxy allow-list (dependency AI2-T1)", () => {
  it("the anonymous AI paths are public in the proxy allow-list, as exact matches only (Track A Public AI Routes checkpoint, carried into Phase 9)", () => {
    // Track C integration: flipped from the AI-2 tripwire (was `false`) now that the Track A allow-list contains exactly these three paths.
    // The negative cases in the next test are unchanged, so the allow-list can still not be broadened by accident.
    for (const path of ANONYMOUS_AI_PATHS) assert.equal(isPublicStorefrontPath(path), true, `${path} must stay public (exact match) so the anonymous assistant is reachable when its flags are on`);
  });

  it("whatever is public, the signed-in and admin AI routes must stay behind sign-in", () => {
    for (const path of ["/account/assistant", "/admin/assistant", "/api/ai/customer/chat", "/api/ai/admin/chat", "/api/ai/customer/conversations", "/api/ai/public", "/api/ai/public/", "/api/ai/public/chat/extra", "/assistant/x"]) {
      assert.equal(isPublicStorefrontPath(path), false, path);
    }
  });
});
