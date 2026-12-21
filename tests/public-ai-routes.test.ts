// Track A compatibility patch: public Customer AI routes.
//
// Two layers are tested:
//   1. the pure path policy `isPublicStorefrontPath()` (exact matches only), and
//   2. the REAL `proxy.ts` default export, called with signed-out requests, so the
//      redirect-to-sign-in behaviour is observed rather than inferred from source text.
//
// What is NOT tested here, on purpose: the AI page and API handlers. They belong to Track B and are absent from this
// baseline, so nothing here proves that anonymous AI works end to end. These tests only prove that the proxy stops
// redirecting the three approved exact paths and keeps redirecting everything near them.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { before, describe, it } from "node:test";

import { isPublicStorefrontPath, isPublicWebhookPath } from "../lib/auth-utils";

const ALLOWED = ["/assistant", "/api/ai/public/chat", "/api/ai/public/session"] as const;

const STILL_DENIED_AI = [
  "/assistant-admin",
  "/assistant/private",
  "/assistant/",
  "/assistants",
  "/Assistant",
  "/api/ai",
  "/api/ai/",
  "/api/ai/public",
  "/api/ai/public/",
  "/api/ai/public/chat/extra",
  "/api/ai/public/chat/",
  "/api/ai/public/session/extra",
  "/api/ai/public/session/",
  "/api/ai/public/sessions",
  "/api/ai/public/chatx",
  "/api/ai/public/CHAT",
  "/api/ai/private/chat",
  "/api/ai/admin",
  "/api/ai/chat",
  "/api/ai/tools",
  "/api/ai/anything/else",
  "/api/aix/public/chat",
  "/api/ai%2Fpublic%2Fchat",
  "/x/api/ai/public/chat",
];

const MUST_STAY_PROTECTED = [
  "/checkout",
  "/order/123",
  "/order",
  "/account",
  "/account/orders",
  "/account/profile",
  "/admin",
  "/admin/products",
  "/admin/payments/reconciliation",
  "/api/admin/notifications",
  "/api/admin/products",
  "/api/support/conversation",
  "/api/payments/paymob/success",
  "/api/payments/paymob/webhook/extra",
];

const UNCHANGED_PUBLIC = [
  "/",
  "/product",
  "/product/nike-air-max",
  "/categories",
  "/categories/clothing",
  "/cart",
  "/search",
  "/api/locale",
  "/api/search",
  "/robots.txt",
  "/sitemap.xml",
  "/images/product.jpg",
  "/favicon.ico",
  "/_next/static/chunk.js",
];

describe("isPublicStorefrontPath: public Customer AI paths", () => {
  it("allows exactly the three approved paths", () => {
    for (const pathname of ALLOWED) assert.equal(isPublicStorefrontPath(pathname), true, pathname);
  });

  it("does not open the rest of /assistant or the /api/ai namespace", () => {
    for (const pathname of STILL_DENIED_AI) assert.equal(isPublicStorefrontPath(pathname), false, pathname);
  });

  it("keeps account, order, checkout, admin, support and payment routes protected", () => {
    for (const pathname of MUST_STAY_PROTECTED) assert.equal(isPublicStorefrontPath(pathname), false, pathname);
  });

  it("leaves the existing storefront routes public", () => {
    for (const pathname of UNCHANGED_PUBLIC) assert.equal(isPublicStorefrontPath(pathname), true, pathname);
  });

  it("does not turn the AI paths into the Paymob webhook exception", () => {
    for (const pathname of ALLOWED) assert.equal(isPublicWebhookPath(pathname), false, pathname);
    assert.equal(isPublicWebhookPath("/api/payments/paymob/webhook"), true);
    assert.equal(isPublicWebhookPath("/api/payments/paymob/webhook/extra"), false);
  });
});

type ProxyFn = (request: unknown, event: unknown) => Promise<Response | undefined>;
let proxy: ProxyFn;
let NextRequestCtor: new (url: string, init?: { method?: string }) => unknown;

before(async () => {
  const req = createRequire(__filename);
  const stub = (id: string, exports: unknown) => {
    const file = req.resolve(id);
    req.cache[file] = { id: file, filename: file, loaded: true, exports } as never;
  };
  stub("server-only", {});
  process.env.DATABASE_URL ??= "postgresql://dummy:dummy@localhost:1/dummy";
  process.env.AUTH_SECRET ??= "public-ai-routes-test-secret-0123456789abcdef";
  process.env.NEXT_PUBLIC_APP_URL ??= "https://shop.example.test";
  NextRequestCtor = (await import("next/server")).NextRequest as never;
  proxy = (await import("../proxy")).default as unknown as ProxyFn;
});

async function signedOut(pathname: string, method = "GET") {
  const request = new NextRequestCtor(`https://shop.example.test${pathname}`, { method });
  const response = await proxy(request, {} as never);
  assert.ok(response, `proxy returned no response for ${pathname}`);
  return response;
}

function redirectsToSignIn(response: Response) {
  const location = response.headers.get("location");
  return response.status >= 300 && response.status < 400 && location !== null && new URL(location).pathname === "/auth/signin";
}

// Phase 9 (B2): a protected JSON API answers 401 JSON instead of redirecting to the HTML sign-in page. "Denied" still means
// "never passed through to the route": pages get the sign-in redirect, `/api/*` gets a 401 with no Location header.
function isDenied(pathname: string, response: Response) {
  if (pathname === "/api" || pathname.startsWith("/api/")) {
    return response.status === 401 && response.headers.get("location") === null && response.headers.get("x-middleware-next") === null;
  }
  return redirectsToSignIn(response);
}

describe("proxy.ts (real default export, signed-out visitor)", () => {
  it("lets the three approved AI paths through without a sign-in redirect", async () => {
    for (const pathname of ALLOWED) {
      const response = await signedOut(pathname);
      assert.equal(redirectsToSignIn(response), false, pathname);
      assert.equal(response.headers.get("location"), null, pathname);
      assert.equal(response.headers.get("x-middleware-next"), "1", `${pathname} should continue to the route`);
    }
  });

  it("lets non-GET requests to the approved API paths through as well (POST chat/session)", async () => {
    for (const pathname of ["/api/ai/public/chat", "/api/ai/public/session"]) {
      const response = await signedOut(pathname, "POST");
      assert.equal(redirectsToSignIn(response), false, pathname);
    }
  });

  it("still denies every neighbouring AI path (page paths redirect to sign-in, API paths answer 401)", async () => {
    for (const pathname of STILL_DENIED_AI.filter((p) => !p.includes("%2F"))) {
      const response = await signedOut(pathname);
      assert.equal(isDenied(pathname, response), true, pathname);
    }
  });

  it("still denies checkout, orders, account, admin and the protected APIs (redirect for pages, 401 for APIs)", async () => {
    for (const pathname of MUST_STAY_PROTECTED) {
      const response = await signedOut(pathname);
      assert.equal(isDenied(pathname, response), true, pathname);
    }
  });

  it("keeps the callback URL of a protected route intact", async () => {
    const response = await signedOut("/checkout");
    assert.equal(new URL(response.headers.get("location") as string).searchParams.get("callbackUrl"), "/checkout");
  });

  it("leaves the Paymob webhook exception unchanged", async () => {
    const response = await signedOut("/api/payments/paymob/webhook", "POST");
    assert.equal(redirectsToSignIn(response), false);
    assert.equal(response.headers.get("x-middleware-next"), "1");
    assert.equal(isDenied("/api/payments/paymob/webhook/extra", await signedOut("/api/payments/paymob/webhook/extra", "POST")), true);
  });

  it("leaves the existing public storefront routes public", async () => {
    for (const pathname of ["/", "/product/nike-air-max", "/categories/clothing", "/cart", "/search", "/api/locale", "/api/search", "/robots.txt", "/sitemap.xml"]) {
      assert.equal(redirectsToSignIn(await signedOut(pathname)), false, pathname);
    }
  });

  it("still sends the security headers on the newly public paths", async () => {
    const response = await signedOut("/assistant");
    assert.ok(response.headers.get("content-security-policy"), "CSP header present");
  });
});
