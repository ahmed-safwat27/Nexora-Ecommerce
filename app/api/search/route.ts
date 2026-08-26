import type { NextRequest } from "next/server";

import { getCatalogProducts } from "@/lib/actions/product.actions";
import { parseCatalogQuery } from "@/lib/catalog-utils";
import { consumeRateLimit, getClientIp, RATE_LIMITS } from "@/lib/rate-limit";

// The catalog query touches Postgres via Prisma, so this must run on the
// Node.js runtime (same requirement as the rest of the app's data access).
export const runtime = "nodejs";

/**
 * JSON search endpoint backing the instant/debounced search UI.
 *
 * Deliberately thin: all validation (trimming, length limits, sort
 * whitelist, page coercion) and query logic already live in
 * `parseCatalogQuery` and `getCatalogProducts`, which is exactly what the
 * server-rendered `/search` page uses. This route exists only so the
 * client can re-run that same, already-safe query without a full page
 * navigation.
 *
 * Unauthenticated and DB-backed, so it's the most exposed "expensive
 * public endpoint" in the app — IP-rate-limited accordingly.
 */
export async function GET(request: NextRequest) {
  const ip = await getClientIp();
  const limit = consumeRateLimit(`search:ip:${ip}`, RATE_LIMITS.SEARCH_PER_IP);
  if (!limit.allowed) {
    return Response.json(
      { error: "Too many search requests. Please slow down." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }

  const query = parseCatalogQuery(Object.fromEntries(request.nextUrl.searchParams));
  const result = await getCatalogProducts(query);
  return Response.json(result);
}
