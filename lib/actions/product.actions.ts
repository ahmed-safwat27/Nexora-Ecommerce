import "server-only";

import { connection } from "next/server";
import { cache } from "react";
import { unstable_cache } from "next/cache";
import type { Prisma } from "@/lib/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { parseProduct, parseProducts, slugSchema } from "@/lib/validators";
import { NEWEST_ORDER, rankProductIdsByPrice } from "@/lib/catalog-query";
import {
  CATALOG_PAGE_SIZE,
  clampPage,
  getPageOffset,
  getTotalPages,
  type CatalogQuery,
} from "@/lib/catalog-utils";

export { CATALOG_PAGE_SIZE };

/**
 * Tags for the public catalog data cache below. The root layout calls
 * `connection()` for its CSP nonce, which already opts every route out of
 * static HTML caching — so these tags don't make any page "static"; they
 * only save repeat Postgres round-trips for the same read-heavy,
 * low-volatility data (categories, featured/latest/related products,
 * product detail) across requests. Admin product/category mutations call
 * `updateTag` (the framework-recommended read-your-own-writes API for
 * Server Actions in this Next.js version) with these same tags, so an
 * admin sees their own edit immediately. Cart and checkout never read
 * through this cache — they re-query Postgres directly for authoritative
 * price/stock — so a stale window here can never make an order incorrect.
 */
export const PRODUCTS_CACHE_TAG = "products";
export const CATEGORIES_CACHE_TAG = "categories";

/** Safety-net TTL alongside tag invalidation, in case a future mutation
 * path forgets to revalidate. Read-heavy/low-volatility data tolerates
 * this window fine. */
const CATALOG_CACHE_REVALIDATE_SECONDS = 3600;

const publicProductInclude = {
  category: { select: { name: true, slug: true } },
  productImages: { orderBy: { position: "asc" as const }, select: { url: true } },
  variants: {
    where: { status: "ACTIVE" as const },
    orderBy: [{ isDefault: "desc" as const }, { createdAt: "asc" as const }],
    select: { id: true, sku: true, name: true, size: true, color: true, price: true, compareAtPrice: true, stock: true, status: true, isDefault: true },
  },
} satisfies Prisma.ProductInclude;

type CatalogRecord = Prisma.ProductGetPayload<{ include: typeof publicProductInclude }>;

function toCatalogProduct(product: CatalogRecord) {
  const variants = product.variants.map((variant) => ({
    ...variant,
    price: variant.price.toString(),
    compareAtPrice: variant.compareAtPrice?.toString() ?? null,
  }));
  const defaultVariant = variants.find((variant) => variant.isDefault) ?? variants[0];
  return {
    id: product.id,
    name: product.name,
    slug: product.slug,
    category: product.category.name,
    categorySlug: product.category.slug,
    images: product.productImages.map(({ url }) => url),
    brand: product.brand,
    description: product.description,
    shortDescription: product.shortDescription,
    status: product.status,
    stock: variants.reduce((sum, variant) => sum + variant.stock, 0),
    price: defaultVariant?.price ?? product.price.toString(),
    rating: product.rating.toString(),
    numReviews: product.numReviews,
    isFeatured: product.isFeatured,
    banner: product.banner,
    createdAt: product.createdAt,
    variants,
  };
}

const publicWhere = {
  status: "ACTIVE" as const,
  category: { status: "ACTIVE" as const },
  productImages: { some: {} },
  variants: { some: { status: "ACTIVE" as const } },
};

const getLatestProductsCached = unstable_cache(
  async () => {
    const data = await prisma.product.findMany({ where: publicWhere, take: env.LATEST_PRODUCTS_LIMIT, orderBy: NEWEST_ORDER, include: publicProductInclude });
    return data.map(toCatalogProduct);
  },
  ["latest-products"],
  { tags: [PRODUCTS_CACHE_TAG], revalidate: CATALOG_CACHE_REVALIDATE_SECONDS },
);

export async function getLatestProducts() {
  await connection();
  return parseProducts(await getLatestProductsCached());
}

const getProductBySlugCached = unstable_cache(
  async (slug: string) => {
    const data = await prisma.product.findFirst({ where: { slug, ...publicWhere }, include: publicProductInclude });
    return data ? toCatalogProduct(data) : null;
  },
  ["product-by-slug"],
  { tags: [PRODUCTS_CACHE_TAG], revalidate: CATALOG_CACHE_REVALIDATE_SECONDS },
);

/**
 * Wrapped in React's `cache()` so `generateMetadata` and the page
 * component for the same product route share one Postgres read per
 * request instead of two (they previously both called this independently).
 */
export const getProductBySlug = cache(async (slug: string) => {
  const parsed = slugSchema.safeParse(slug);
  if (!parsed.success) return null;
  await connection();
  const data = await getProductBySlugCached(parsed.data);
  return data ? parseProduct(data) : null;
});

const getActiveCategoriesCached = unstable_cache(
  async () => prisma.category.findMany({ where: { status: "ACTIVE" }, select: { id: true, name: true, slug: true, description: true }, orderBy: { name: "asc" } }),
  ["active-categories"],
  { tags: [CATEGORIES_CACHE_TAG], revalidate: CATALOG_CACHE_REVALIDATE_SECONDS },
);

function buildCatalogWhere(query: CatalogQuery): Prisma.ProductWhereInput {
  return {
    ...publicWhere,
    ...(query.category ? { category: { slug: query.category, status: "ACTIVE" } } : {}),
    ...(query.q ? { OR: [
      { name: { contains: query.q, mode: "insensitive" } },
      { description: { contains: query.q, mode: "insensitive" } },
      { brand: { contains: query.q, mode: "insensitive" } },
      { category: { name: { contains: query.q, mode: "insensitive" } } },
      { variants: { some: { sku: { contains: query.q, mode: "insensitive" } } } },
    ] } : {}),
  };
}

/**
 * Total matching products for a catalog query: one indexed `count`, no rows.
 * Pages use it to decide an out-of-range redirect *before* they start
 * streaming (a redirect after a Suspense fallback is only a 200 + meta
 * refresh). Uses the same `where` as `getCatalogProducts`.
 */
export async function countCatalogProducts(query: CatalogQuery): Promise<number> {
  await connection();
  return prisma.product.count({ where: buildCatalogWhere(query) });
}

export async function getCatalogProducts(query: CatalogQuery) {
  await connection();
  const where = buildCatalogWhere(query);
  // Search results themselves aren't cached here: the query-string surface
  // (q × category × sort × page) makes for a huge, mostly-single-use key
  // space with little reuse, unlike the fixed handful of catalog reads
  // below. The active-categories side of this Promise.all is the one part
  // that repeats identically across every catalog/search request, so it
  // reuses the same cache as `getActiveCategories`.
  const categoriesPromise = getActiveCategoriesCached();
  let products: CatalogRecord[];
  let totalProducts: number;
  let page: number;

  if (query.sort === "price-low" || query.sort === "price-high") {
    // The storefront price is the cheapest *purchasable* variant, which
    // Postgres can't order by through a filtered relation. Rank the
    // matching ids in code (with an id tie-break), then load just the
    // requested page. Only id/date/variant price+stock are read for ranking.
    const orderedIds = await rankProductIdsByPrice(prisma, where, query.sort === "price-low" ? "asc" : "desc");
    totalProducts = orderedIds.length;
    page = clampPage(query.page, getTotalPages(totalProducts));
    const offset = getPageOffset(page);
    const pageIds = orderedIds.slice(offset, offset + CATALOG_PAGE_SIZE);
    const rows = pageIds.length ? await prisma.product.findMany({ where: { id: { in: pageIds } }, include: publicProductInclude }) : [];
    const byId = new Map(rows.map((row) => [row.id, row]));
    products = pageIds.flatMap((id) => byId.get(id) ?? []);
  } else {
    totalProducts = await prisma.product.count({ where });
    page = clampPage(query.page, getTotalPages(totalProducts));
    products = await prisma.product.findMany({ where, orderBy: NEWEST_ORDER, skip: getPageOffset(page), take: CATALOG_PAGE_SIZE, include: publicProductInclude });
  }
  const categories = await categoriesPromise;
  const totalPages = getTotalPages(totalProducts);
  return { products: parseProducts(products.map(toCatalogProduct)), categories, page, totalPages, totalProducts };
}

const getRelatedProductsCached = unstable_cache(
  async (categorySlug: string, excludeSlug: string) => {
    const data = await prisma.product.findMany({
      where: { ...publicWhere, slug: { not: excludeSlug }, category: { slug: categorySlug, status: "ACTIVE" } },
      take: 4,
      orderBy: NEWEST_ORDER,
      include: publicProductInclude,
    });
    return data.map(toCatalogProduct);
  },
  ["related-products"],
  { tags: [PRODUCTS_CACHE_TAG], revalidate: CATALOG_CACHE_REVALIDATE_SECONDS },
);

export async function getRelatedProducts(categorySlug: string, excludeSlug: string) {
  await connection();
  return parseProducts(await getRelatedProductsCached(categorySlug, excludeSlug));
}

const getFeaturedProductsCached = unstable_cache(
  async () => {
    const products = await prisma.product.findMany({ where: { ...publicWhere, isFeatured: true }, orderBy: NEWEST_ORDER, take: 4, include: publicProductInclude });
    return products.map(toCatalogProduct);
  },
  ["featured-products"],
  { tags: [PRODUCTS_CACHE_TAG], revalidate: CATALOG_CACHE_REVALIDATE_SECONDS },
);

export async function getFeaturedProducts() {
  await connection();
  return parseProducts(await getFeaturedProductsCached());
}

export async function getActiveCategories() {
  await connection();
  return getActiveCategoriesCached();
}
