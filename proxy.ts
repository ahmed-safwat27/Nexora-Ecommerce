import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import NextAuth from "next-auth";

import { authConfig } from "@/auth.config";
import {
  UNAUTHENTICATED_API_BODY,
  getSafeCallbackUrl,
  isApiPath,
  isPublicWebhookPath,
  isPublicStorefrontPath,
} from "@/lib/auth-utils";
import { getCanonicalListingRedirect } from "@/lib/catalog-utils";
import { applySecurityHeaders } from "@/lib/security-headers";

// Deliberately built from the edge-safe `authConfig`, not imported from
// `@/auth`. Middleware runs in the Edge Runtime, and `@/auth` pulls in the
// Prisma adapter and bcrypt (both Node.js-only) — importing it here broke
// the build. This lightweight instance only decodes the JWT session
// cookie, which is all middleware needs to know whether a user is signed
// in.
const { auth } = NextAuth(authConfig);

type RequestWithAuth = NextRequest & {
  auth?: {
    user?: {
      id?: string;
      email?: string | null;
      name?: string | null;
      role?: string | null;
    } | null;
  } | null;
};

export default auth((request: NextRequest) => {
  const { nextUrl } = request;
  const pathname = nextUrl.pathname;

  const isAuthRoute = pathname === "/auth" || pathname.startsWith("/auth/");
  const isApiAuthRoute =
    pathname === "/api/auth" || pathname.startsWith("/api/auth/");
  const isPublicRoute = isPublicStorefrontPath(pathname);
  const isVerifiedPaymentWebhook = isPublicWebhookPath(pathname);

  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  applySecurityHeaders(requestHeaders, nonce);
  const secure = (response: NextResponse) => {
    applySecurityHeaders(response.headers, nonce);
    return response;
  };

  // Canonical listing URLs (`?page=1`, `?page=abc`, retired `?sort=rating`, ...)
  // get a real HTTP redirect here, before rendering starts. Pure string work,
  // no database access. Only GET/HEAD; data-dependent redirects (out-of-range
  // pages) stay in the page, which runs before its own Suspense boundary.
  if (request.method === "GET" || request.method === "HEAD") {
    const canonical = getCanonicalListingRedirect(pathname, nextUrl.searchParams);
    if (canonical) return secure(NextResponse.redirect(new URL(canonical, request.url), 308));
  }

  if (isApiAuthRoute || isAuthRoute || isPublicRoute || isVerifiedPaymentWebhook) {
    return secure(NextResponse.next({ request: { headers: requestHeaders } }));
  }

  const authRequest = request as RequestWithAuth;

  if (!authRequest.auth?.user) {
    // Protected JSON API: answer with 401 JSON, never an HTML redirect. `no-store` keeps intermediaries from caching it.
    if (isApiPath(pathname)) {
      return secure(NextResponse.json(UNAUTHENTICATED_API_BODY, { status: 401, headers: { "Cache-Control": "no-store" } }));
    }
    const callbackUrl = getSafeCallbackUrl(`${pathname}${nextUrl.search}`);
    const signInUrl = new URL(`/auth/signin`, request.url);
    signInUrl.searchParams.set("callbackUrl", callbackUrl);

    return secure(NextResponse.redirect(signInUrl));
  }

  return secure(NextResponse.next({ request: { headers: requestHeaders } }));
});

export const config = {
  matcher: ["/((?!api/auth|_next/static|_next/image|favicon.ico|images).*)"],
};
