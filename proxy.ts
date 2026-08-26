import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import NextAuth from "next-auth";

import { authConfig } from "@/auth.config";
import {
  getSafeCallbackUrl,
  isPublicWebhookPath,
  isPublicStorefrontPath,
} from "@/lib/auth-utils";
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

  if (isApiAuthRoute || isAuthRoute || isPublicRoute || isVerifiedPaymentWebhook) {
    return secure(NextResponse.next({ request: { headers: requestHeaders } }));
  }

  const authRequest = request as RequestWithAuth;

  if (!authRequest.auth?.user) {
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
