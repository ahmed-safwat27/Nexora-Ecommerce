// Phase 9 / B2: protected JSON APIs answer 401 JSON for anonymous callers (not a 307 to the HTML sign-in page).
// Exercises the REAL proxy.ts default export. Authenticated cases use a genuine Auth.js session JWT minted with the
// test secret, so pass-through is observed rather than assumed.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { before, describe, it } from "node:test";

import { UNAUTHENTICATED_API_BODY, isApiPath } from "../lib/auth-utils";

type ProxyFn = (request: unknown, event: unknown) => Promise<Response | undefined>;
let proxy: ProxyFn;
let NextRequestCtor: new (url: string, init?: { method?: string; headers?: Record<string, string> }) => unknown;
let sessionCookie: string;

const ORIGIN = "https://shop.example.test";
const SECRET = "phase9-api-auth-test-secret-0123456789abcdef";
const COOKIE_NAME = "__Secure-authjs.session-token";

const PROTECTED_APIS = [
  "/api/admin/notifications",
  "/api/admin/notifications/unread-count",
  "/api/admin/products/images",
  "/api/notifications",
  "/api/notifications/unread-count",
  "/api/support/conversation",
  "/api/support/conversation/00000000-0000-4000-8000-000000000000",
  "/api/support/admin/conversations",
  "/api/support/admin/conversations/00000000-0000-4000-8000-000000000000",
  // protected neighbours of the three public AI paths and of the Paymob webhook
  "/api/ai",
  "/api/ai/public",
  "/api/ai/public/chat/extra",
  "/api/ai/public/session/extra",
  "/api/ai/admin",
  "/api/payments/paymob/webhook/extra",
  "/api/payments/paymob/success",
];
const PUBLIC_APIS = ["/api/search", "/api/locale", "/api/auth/session", "/api/ai/public/chat", "/api/ai/public/session"];

before(async () => {
  const req = createRequire(__filename);
  req.cache[req.resolve("server-only")] = { id: "server-only", filename: "server-only", loaded: true, exports: {} } as never;
  process.env.DATABASE_URL ??= "postgresql://dummy:dummy@localhost:1/dummy";
  process.env.AUTH_SECRET = SECRET;
  process.env.NEXT_PUBLIC_APP_URL ??= ORIGIN;
  NextRequestCtor = (await import("next/server")).NextRequest as never;
  proxy = (await import("../proxy")).default as unknown as ProxyFn;
  const { encode } = await import("next-auth/jwt");
  const token = await encode({ token: { sub: "11111111-1111-4111-8111-111111111111", id: "11111111-1111-4111-8111-111111111111", role: "USER", email: "c@example.test" }, secret: SECRET, salt: COOKIE_NAME });
  sessionCookie = `${COOKIE_NAME}=${token}`;
});

const call = async (pathname: string, method = "GET", headers: Record<string, string> = {}) => {
  const response = await proxy(new NextRequestCtor(`${ORIGIN}${pathname}`, { method, headers }), {} as never);
  assert.ok(response, `no response for ${pathname}`);
  return response;
};

describe("isApiPath", () => {
  it("matches the API namespace only", () => {
    for (const p of ["/api", "/api/x", "/api/ai/public/chat"]) assert.equal(isApiPath(p), true, p);
    for (const p of ["/apix", "/apiary", "/x/api/y", "/account/api", "/", "/API/x"]) assert.equal(isApiPath(p), false, p);
  });
});

describe("proxy: anonymous protected API requests get JSON 401", () => {
  it("returns 401 + JSON + no-store and no Location for every protected API, on every method", async () => {
    for (const pathname of PROTECTED_APIS) {
      for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
        const response = await call(pathname, method);
        assert.equal(response.status, 401, `${method} ${pathname}`);
        assert.equal(response.headers.get("location"), null, `${method} ${pathname}: must not redirect`);
        assert.equal(response.headers.get("x-middleware-next"), null, `${method} ${pathname}: must not reach the route`);
        assert.match(response.headers.get("content-type") ?? "", /^application\/json/);
        assert.equal(response.headers.get("cache-control"), "no-store");
        assert.deepEqual(await response.json(), UNAUTHENTICATED_API_BODY);
      }
    }
  });

  it("does not echo the path, query or any request data in the body", async () => {
    const response = await call("/api/support/conversation/00000000-0000-4000-8000-000000000000?afterSeq=7&secret=abc", "POST");
    assert.equal(JSON.stringify(await response.json()), JSON.stringify(UNAUTHENTICATED_API_BODY));
  });

  it("still sends the full security header set on the 401", async () => {
    const response = await call("/api/notifications");
    for (const name of ["content-security-policy", "x-content-type-options", "x-frame-options", "referrer-policy", "permissions-policy"]) {
      assert.ok(response.headers.get(name), name);
    }
  });

  it("the body shape matches the notification routes' own 401", async () => {
    const { unauthenticated } = await import("../lib/notifications/http");
    const own = await (unauthenticated as () => Response)().json();
    assert.deepEqual(own, UNAUTHENTICATED_API_BODY);
  });
});

describe("proxy: page navigations keep the sign-in redirect", () => {
  it("redirects protected PAGES (not 401) and preserves the callback URL", async () => {
    for (const pathname of ["/checkout", "/account/orders", "/account/support/abc", "/admin", "/admin/support", "/order/123"]) {
      const response = await call(pathname);
      assert.ok(response.status >= 300 && response.status < 400, pathname);
      const location = new URL(response.headers.get("location") as string);
      assert.equal(location.pathname, "/auth/signin");
      assert.equal(location.searchParams.get("callbackUrl"), pathname);
    }
  });
});

describe("proxy: public routes are untouched by the API 401 rule", () => {
  it("lets the public APIs (incl. the three exact AI paths) through, signed out", async () => {
    for (const pathname of PUBLIC_APIS) {
      const response = await call(pathname, pathname.startsWith("/api/ai") ? "POST" : "GET");
      assert.notEqual(response.status, 401, pathname);
      assert.equal(response.headers.get("x-middleware-next"), "1", pathname);
    }
  });

  it("lets the verified Paymob webhook through signed out (its own HMAC check is the authentication)", async () => {
    const response = await call("/api/payments/paymob/webhook", "POST");
    assert.equal(response.headers.get("x-middleware-next"), "1");
  });
});

describe("proxy: an authenticated session passes through unchanged", () => {
  it("lets a signed-in customer reach protected API and page routes (route-level role checks decide the rest)", async () => {
    for (const pathname of ["/api/notifications", "/api/support/conversation", "/api/admin/notifications", "/api/support/admin/conversations", "/account/orders", "/admin"]) {
      const response = await call(pathname, "GET", { cookie: sessionCookie });
      assert.equal(response.headers.get("x-middleware-next"), "1", pathname);
      assert.notEqual(response.status, 401, pathname);
      assert.equal(response.headers.get("location"), null, pathname);
    }
  });

  it("rejects a session token signed with a different secret as anonymous", async () => {
    const { encode } = await import("next-auth/jwt");
    const forged = await encode({ token: { sub: "22222222-2222-4222-8222-222222222222", role: "ADMIN" }, secret: "some-other-secret-0123456789abcdef0123", salt: COOKIE_NAME });
    const response = await call("/api/admin/notifications", "GET", { cookie: `${COOKIE_NAME}=${forged}` });
    assert.equal(response.status, 401);
  });
});
