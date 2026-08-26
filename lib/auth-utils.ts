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
