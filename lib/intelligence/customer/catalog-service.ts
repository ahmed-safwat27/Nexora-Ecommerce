import { discoverWithinBudget, type BudgetOutcome } from "./budget";
import { isInStock, minAvailablePriceCents, minPriceCents, type CatalogProduct } from "./catalog-types";
import { normalizeText } from "./search/normalize";
import { searchCatalog, type SearchHit } from "./search/rank";
import { findSimilar, type SimilarHit } from "./similar";

/**
 * Catalog use-cases for the Customer AI, over a `CatalogSource`. The source is the ONLY thing that reads data (the Prisma-backed
 * one lives in services/catalog-db.ts and applies the storefront visibility rule); this layer is pure ranking and filtering, so
 * the same logic runs against an in-memory fixture in unit tests and against PostgreSQL in integration tests.
 */
export type CatalogCorpus = Readonly<{ products: readonly CatalogProduct[]; truncated: boolean }>;
export type CatalogSource = Readonly<{
  /** The public catalog, bounded. */
  loadAll(): Promise<CatalogCorpus>;
  /** Public products by slug (hidden or unknown slugs are simply absent: the same answer for both). */
  loadBySlugs(slugs: readonly string[]): Promise<readonly CatalogProduct[]>;
}>;

export type CategoryRef = Readonly<{ name: string; slug: string }>;

function categoriesOf(products: readonly CatalogProduct[]): CategoryRef[] {
  const seen = new Map<string, CategoryRef>();
  for (const p of products) if (!seen.has(p.categorySlug)) seen.set(p.categorySlug, { name: p.categoryName, slug: p.categorySlug });
  return [...seen.values()].sort((a, b) => (a.slug < b.slug ? -1 : 1));
}

/** Resolve a category the customer named (slug or name, any script/case) against categories that actually have visible products. */
function resolveCategory(products: readonly CatalogProduct[], wanted: string | undefined): { slug: string | null; notFound: boolean } {
  if (!wanted) return { slug: null, notFound: false };
  const norm = normalizeText(wanted);
  for (const c of categoriesOf(products)) if (c.slug === wanted.trim().toLowerCase() || normalizeText(c.name) === norm || normalizeText(c.slug) === norm) return { slug: c.slug, notFound: false };
  return { slug: null, notFound: true };
}

export type CatalogService = Readonly<{
  search(args: { query: string; category?: string; minPriceCents?: number; maxPriceCents?: number; inStockOnly: boolean; limit: number }): Promise<{
    mode: "ranked" | "browse";
    hits: readonly SearchHit[];
    totalMatches: number;
    truncated: boolean;
    categoryNotFound: boolean;
    categories: readonly CategoryRef[];
  }>;
  details(slug: string): Promise<CatalogProduct | null>;
  compare(slugs: readonly string[]): Promise<{ products: readonly CatalogProduct[]; missing: readonly string[] }>;
  similar(slug: string, args: { availableOnly: boolean; onlyCheaper: boolean; limit: number }): Promise<{ base: CatalogProduct; hits: readonly SimilarHit[]; truncated: boolean } | null>;
  budget(args: { budgetCents: number; includesShipping: boolean; category?: string; query?: string; limit: number }): Promise<BudgetOutcome & { truncated: boolean; categoryNotFound: boolean; categories: readonly CategoryRef[] }>;
}>;

export function createCatalogService(source: CatalogSource): CatalogService {
  return {
    async search(args) {
      const corpus = await source.loadAll();
      const category = resolveCategory(corpus.products, args.category);
      let pool = corpus.products.filter((p) => !category.slug || p.categorySlug === category.slug);
      if (args.inStockOnly) pool = pool.filter(isInStock);
      // A price window applies to the product's cheapest purchasable-or-listed price, in integer piastres.
      const priceOf = (p: CatalogProduct) => (args.inStockOnly ? minAvailablePriceCents(p) ?? minPriceCents(p) : minPriceCents(p));
      if (args.minPriceCents !== undefined) pool = pool.filter((p) => priceOf(p) >= args.minPriceCents!);
      if (args.maxPriceCents !== undefined) pool = pool.filter((p) => priceOf(p) <= args.maxPriceCents!);
      const outcome = searchCatalog(pool, args.query);
      return {
        mode: outcome.mode,
        hits: outcome.hits.slice(0, args.limit),
        totalMatches: outcome.hits.length,
        truncated: corpus.truncated,
        categoryNotFound: category.notFound,
        categories: categoriesOf(corpus.products),
      };
    },
    async details(slug) {
      const found = await source.loadBySlugs([slug]);
      return found[0] ?? null;
    },
    async compare(slugs) {
      const unique = [...new Set(slugs)];
      const found = await source.loadBySlugs(unique);
      const bySlug = new Map(found.map((p) => [p.slug, p]));
      const products = unique.flatMap((s) => (bySlug.has(s) ? [bySlug.get(s)!] : []));
      return { products, missing: unique.filter((s) => !bySlug.has(s)) };
    },
    async similar(slug, args) {
      const corpus = await source.loadAll();
      const base = corpus.products.find((p) => p.slug === slug) ?? (await source.loadBySlugs([slug]))[0];
      if (!base) return null;
      return { base, hits: findSimilar(base, corpus.products, args), truncated: corpus.truncated };
    },
    async budget(args) {
      const corpus = await source.loadAll();
      const category = resolveCategory(corpus.products, args.category);
      let pool = corpus.products.filter((p) => !category.slug || p.categorySlug === category.slug);
      if (args.query) {
        const keep = new Set(searchCatalog(pool, args.query).hits.map((h) => h.product.slug));
        pool = pool.filter((p) => keep.has(p.slug));
      }
      return { ...discoverWithinBudget(pool, args), truncated: corpus.truncated, categoryNotFound: category.notFound, categories: categoriesOf(corpus.products) };
    },
  };
}
