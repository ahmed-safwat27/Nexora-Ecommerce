import { z } from "@/lib/zod";

/**
 * Supported sort modes. There is deliberately no "rating" sort: the project
 * has no reviews feature, so `Product.rating` is never populated with real
 * data. Old or hand-written `?sort=rating` URLs fall back to "newest".
 */
export const CATALOG_SORTS = ["newest", "price-low", "price-high"] as const;
export type CatalogSort = (typeof CATALOG_SORTS)[number];

export const CATALOG_PAGE_SIZE = 12;

/** Upper bound for a requested page, so an offset can never be unbounded. */
export const MAX_CATALOG_PAGE = 1000;

/**
 * Coerces any untrusted page value (missing, text, zero, negative, decimal,
 * huge, array) into a safe integer in `[1, MAX_CATALOG_PAGE]`.
 */
export function normalizePage(value: unknown): number {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw === "number") {
    if (!Number.isInteger(raw)) return 1;
    return Math.min(Math.max(raw, 1), MAX_CATALOG_PAGE);
  }
  if (typeof raw !== "string") return 1;
  const trimmed = raw.trim();
  if (!/^\d{1,9}$/.test(trimmed)) return 1;
  return Math.min(Math.max(Number(trimmed), 1), MAX_CATALOG_PAGE);
}

export function getTotalPages(totalItems: number, pageSize = CATALOG_PAGE_SIZE): number {
  if (!Number.isFinite(totalItems) || totalItems <= 0) return 1;
  return Math.max(1, Math.ceil(totalItems / pageSize));
}

/** Clamps a (already normalized) page into the valid range for `totalPages`. */
export function clampPage(page: number, totalPages: number): number {
  return Math.min(normalizePage(page), Math.max(1, totalPages));
}

export function getPageOffset(page: number, pageSize = CATALOG_PAGE_SIZE): number {
  return (normalizePage(page) - 1) * pageSize;
}

/**
 * Whether the requested page lies beyond the last page, i.e. the caller
 * should redirect to the canonical last-page URL instead of rendering
 * duplicated results.
 */
export function isPageOutOfRange(requestedPage: number, totalPages: number): boolean {
  return requestedPage > Math.max(1, totalPages);
}

export const catalogQuerySchema = z.object({
  q: z.string().trim().max(100).catch(""),
  category: z.string().trim().max(100).catch(""),
  sort: z.enum(CATALOG_SORTS).catch("newest"),
  page: z.unknown().transform(normalizePage),
});

export type CatalogQuery = z.infer<typeof catalogQuerySchema>;

export function parseCatalogQuery(input: Record<string, string | string[] | undefined>): CatalogQuery {
  const first = (value: string | string[] | undefined) =>
    Array.isArray(value) ? value[0] : value;

  return catalogQuerySchema.parse({
    q: first(input.q),
    category: first(input.category),
    sort: first(input.sort),
    page: first(input.page),
  });
}

export function catalogUrl(query: CatalogQuery, page = query.page): string {
  const params = new URLSearchParams();
  if (query.q) params.set("q", query.q);
  if (query.category) params.set("category", query.category);
  if (query.sort !== "newest") params.set("sort", query.sort);
  if (page > 1) params.set("page", String(page));
  const suffix = params.toString();
  return suffix ? `/search?${suffix}` : "/search";
}

/**
 * Builds a listing URL for `basePath`, preserving unrelated query params and
 * omitting `page` for page 1 so page 1 keeps its canonical URL.
 */
export function buildPageHref(
  basePath: string,
  params: Record<string, string | undefined> | URLSearchParams,
  page: number,
): string {
  const search = new URLSearchParams();
  const entries = params instanceof URLSearchParams ? Array.from(params.entries()) : Object.entries(params);
  for (const [key, value] of entries) {
    if (key === "page" || value === undefined || value === "") continue;
    search.set(key, value);
  }
  if (page > 1) search.set("page", String(normalizePage(page)));
  const suffix = search.toString();
  return suffix ? `${basePath}?${suffix}` : basePath;
}

type RawSearchParams = Record<string, string | string[] | undefined>;
const firstParam = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

/**
 * If the request's `page` or `sort` parameter is malformed (`?page=abc`,
 * `?page=0`, explicit `?page=1`, retired `?sort=rating`, `?sort=newest`),
 * returns the canonical `/search` URL to redirect to; otherwise `null`.
 * Never returns the request's own URL, so it cannot loop.
 */
export function getCanonicalCatalogRedirect(raw: RawSearchParams, query: CatalogQuery): string | null {
  const rawPage = firstParam(raw.page);
  const rawSort = firstParam(raw.sort);
  const pageIsCanonical = rawPage === undefined || (query.page > 1 && rawPage === String(query.page));
  const sortIsCanonical = rawSort === undefined || (query.sort !== "newest" && rawSort === query.sort);
  return pageIsCanonical && sortIsCanonical ? null : catalogUrl(query);
}

/**
 * Indexing policy for `/search`. Only the unfiltered catalog (any page) is
 * indexable; internal search results, category filters and non-default
 * sorts are `noindex, follow` so crawlers do not index an unbounded set of
 * query-string variants. Indexable pages are self-canonical.
 */
export function getSearchIndexing(query: CatalogQuery): { index: boolean; canonical: string | null } {
  const filtered = Boolean(query.q) || Boolean(query.category) || query.sort !== "newest";
  return filtered ? { index: false, canonical: null } : { index: true, canonical: catalogUrl(query) };
}

export type PaginationItem = number | "ellipsis-start" | "ellipsis-end";

/**
 * Page numbers to render: first, last, the current page and `siblings` pages
 * either side, with ellipses where pages are skipped. Never emits a gap of a
 * single page (that page is shown instead of an ellipsis).
 */
export function getPaginationItems(currentPage: number, totalPages: number, siblings = 1): PaginationItem[] {
  const total = Math.max(1, Math.floor(totalPages));
  const current = Math.min(Math.max(1, Math.floor(currentPage)), total);
  const visible = new Set<number>([1, total]);
  for (let page = current - siblings; page <= current + siblings; page += 1) {
    if (page >= 1 && page <= total) visible.add(page);
  }
  const sorted = Array.from(visible).sort((a, b) => a - b);
  const items: PaginationItem[] = [];
  sorted.forEach((page, index) => {
    const previous = sorted[index - 1];
    if (previous !== undefined) {
      if (page - previous === 2) items.push(previous + 1);
      else if (page - previous > 2) items.push(previous === 1 || index === 1 ? "ellipsis-start" : "ellipsis-end");
    }
    items.push(page);
  });
  return items;
}

/** Canonical category listing URL (`?page=N` only for page 2 and up). */
export function categoryUrl(slug: string, page = 1): string {
  return buildPageHref(`/categories/${encodeURIComponent(slug)}`, {}, page);
}

type SortableVariant = { price: string | number; stock: number; status: "ACTIVE" | "ARCHIVED" };

const toCents = (value: string | number) => Math.round(Number(value) * 100);

/**
 * The price the storefront presents for a product, mirroring
 * `getProductPriceLabel`: the lowest price among purchasable (active,
 * in-stock) variants, falling back to the lowest active price when every
 * variant is sold out. Sold-out variants therefore never count as the
 * cheapest option while an available variant exists. Returns `null` when
 * there is no active variant.
 */
export function getEffectiveSortPrice(variants: ReadonlyArray<SortableVariant>): number | null {
  const active = variants.filter((variant) => variant.status === "ACTIVE");
  if (!active.length) return null;
  const purchasable = active.filter((variant) => variant.stock > 0);
  const presented = purchasable.length ? purchasable : active;
  return Math.min(...presented.map((variant) => toCents(variant.price)));
}

export type SortableCatalogEntry = { id: string; createdAt: Date; variants: ReadonlyArray<SortableVariant> };

/**
 * Orders product ids by effective price with a total, deterministic
 * tie-break chain: price, then newest first, then id. Entries without a
 * price sort last in both directions.
 */
export function sortIdsByEffectivePrice(
  entries: ReadonlyArray<SortableCatalogEntry>,
  direction: "asc" | "desc",
): string[] {
  const ranked = entries.map((entry) => ({
    id: entry.id,
    time: entry.createdAt.getTime(),
    price: getEffectiveSortPrice(entry.variants),
  }));
  ranked.sort((a, b) => {
    if (a.price === null || b.price === null) {
      if (a.price === b.price) return a.time !== b.time ? b.time - a.time : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      return a.price === null ? 1 : -1;
    }
    if (a.price !== b.price) return direction === "asc" ? a.price - b.price : b.price - a.price;
    if (a.time !== b.time) return b.time - a.time;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return ranked.map((entry) => entry.id);
}

export function getCatalogSortPrice(
  variants: ReadonlyArray<{ price: string; status: "ACTIVE" | "ARCHIVED" }>,
): string {
  const active = variants.filter((variant) => variant.status === "ACTIVE");
  const candidates = active.length ? active : variants;
  if (!candidates.length) throw new Error("At least one variant is required");
  return candidates.reduce(
    (lowest, variant) => Number(variant.price) < Number(lowest) ? variant.price : lowest,
    candidates[0].price,
  );
}

/**
 * Pure, DB-free canonicalisation of a listing request URL, used by `proxy.ts`
 * so malformed or redundant pagination/sort params get a real HTTP redirect
 * *before* any rendering starts. (A `redirect()` thrown from a page that is
 * already streaming a `loading.tsx`/Suspense fallback can only be delivered
 * as a 200 + meta refresh.)
 *
 * Handles `/search` and `/categories/:slug`. Returns the canonical
 * path + query, or `null` when the request is already canonical (so it can
 * never loop). Data-dependent cases (out-of-range pages) are NOT handled here;
 * they need the product count and are redirected by the page itself.
 */
export function getCanonicalListingRedirect(pathname: string, searchParams: URLSearchParams): string | null {
  const raw: RawSearchParams = {};
  for (const key of new Set(searchParams.keys())) {
    const values = searchParams.getAll(key);
    raw[key] = values.length > 1 ? values : values[0];
  }

  if (pathname === "/search" || pathname === "/search/") {
    const query = parseCatalogQuery(raw);
    return getCanonicalCatalogRedirect(raw, query);
  }

  const match = /^\/categories\/([^/]+)\/?$/.exec(pathname);
  if (!match) return null;
  const rawPage = firstParam(raw.page);
  const page = normalizePage(rawPage);
  const canonicalPage = page > 1 ? String(page) : undefined;
  if (rawPage === canonicalPage) return null;
  // Keep the slug segment exactly as requested (already percent-encoded).
  return buildPageHref(`/categories/${match[1]}`, {}, page);
}
