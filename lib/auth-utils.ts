const DEFAULT_CALLBACK_URL = "/";

export function isPublicStorefrontPath(pathname: string): boolean {
  return (
    pathname === "/" ||
    pathname === "/product" ||
    pathname.startsWith("/product/") ||
    pathname === "/categories" ||
    pathname.startsWith("/categories/") ||
    pathname === "/cart" ||
    pathname === "/search" ||
    // Public, read-only/idempotent endpoints used by the anonymous storefront:
    // `/api/locale` only sets the validated language cookie, `/api/search` is the
    // IP-rate-limited catalog search. Exact matches only (no prefixes).
    pathname === "/api/locale" ||
    pathname === "/api/search" ||
    // Anonymous Customer AI (Track B AI-2). Path policy only: these three exact
    // paths may be reached without a session so the proxy does not redirect
    // visitors to sign-in. The handlers (not present in this baseline) own the
    // feature flags, anonymous identity, quotas, validation and origin checks.
    // Exact matches only: the rest of `/assistant/*` and `/api/ai/*` stays protected.
    pathname === "/assistant" ||
    pathname === "/api/ai/public/chat" ||
    pathname === "/api/ai/public/session" ||
    pathname === "/robots.txt" ||
    pathname === "/sitemap.xml" ||
    pathname.startsWith("/_next/") ||
    pathname.startsWith("/images/") ||
    pathname === "/favicon.ico"
  );
}

export function isAdminRole(role: string | null | undefined): boolean {
  return role === "ADMIN";
}

export function isPublicWebhookPath(pathname: string): boolean {
  return pathname === "/api/payments/paymob/webhook";
}

export function getSafeCallbackUrl(value: string | null | undefined, fallback = DEFAULT_CALLBACK_URL) {
  if (typeof value !== "string") {
    return fallback;
  }

  const trimmed = value.trim();

  if (!trimmed) {
    return fallback;
  }

  if (
    trimmed.startsWith("//") ||
    trimmed.startsWith("\\\\") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("ftp://") ||
    trimmed.includes("\0")
  ) {
    return fallback;
  }

  if (!trimmed.startsWith("/")) {
    return fallback;
  }

  try {
    const parsed = new URL(trimmed, "http://localhost");
    const decodedPathname = decodeURIComponent(parsed.pathname);

    if (
      parsed.origin !== "http://localhost" ||
      decodedPathname.startsWith("//") ||
      decodedPathname.includes("\\") ||
      decodedPathname.includes("\0")
    ) {
      return fallback;
    }

    return `${parsed.pathname}${parsed.search}${parsed.hash}` || fallback;
  } catch {
    return fallback;
  }
}

/**
 * True for the application's JSON API namespace. Used by the proxy so that an anonymous caller of a protected API gets
 * a machine-readable 401 instead of an HTML redirect to the sign-in page (which breaks `fetch` consumers and polling
 * clients). Page navigations keep the sign-in redirect. Public API paths (`/api/auth/*`, the verified payment webhook,
 * `/api/search`, the three exact public AI paths) are decided earlier and never reach this check.
 */
export function isApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

/** The body of the proxy's 401 for protected API routes; same error code the notification routes already use. */
export const UNAUTHENTICATED_API_BODY = { error: "UNAUTHENTICATED" } as const;
