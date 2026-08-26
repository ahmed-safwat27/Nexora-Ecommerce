"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { AlertCircleIcon, Loader2Icon, SearchIcon } from "lucide-react";

import ProductList from "@/components/shared/product/product-list";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { useDebouncedValue } from "@/lib/hooks/use-debounced-value";
import {
  CATALOG_SORTS,
  catalogUrl,
  type CatalogQuery,
  type CatalogSort,
} from "@/lib/catalog-utils";
import { parseProducts, type Product } from "@/lib/validators";

const sortLabels: Record<CatalogSort, string> = {
  newest: "Newest",
  "price-low": "Price: low to high",
  "price-high": "Price: high to low",
  rating: "Highest rated",
};

// Typing pauses for this long before a search request goes out. Long
// enough to avoid a request per keystroke, short enough that the UI still
// feels instant.
const SEARCH_DEBOUNCE_MS = 300;

type Category = { id: string; name: string; slug: string };

type CatalogResult = {
  products: Product[];
  categories: Category[];
  page: number;
  totalPages: number;
  totalProducts: number;
};

// Shape returned by both the initial server render and the /api/search
// JSON endpoint: identical to CatalogResult, except `products` has crossed
// a serialization boundary (Date -> ISO string), so it needs `parseProducts`
// before it can be treated as `Product[]`.
type RawCatalogResult = Omit<CatalogResult, "products"> & { products: unknown[] };

export function CatalogSearch({
  initialQuery,
  initialResult,
}: {
  initialQuery: CatalogQuery;
  initialResult: RawCatalogResult;
}) {
  const [q, setQ] = useState(initialQuery.q);
  const [category, setCategory] = useState(initialQuery.category);
  const [sort, setSort] = useState<CatalogSort>(initialQuery.sort);
  const debouncedQ = useDebouncedValue(q, SEARCH_DEBOUNCE_MS);

  const [result, setResult] = useState<CatalogResult>(() => ({
    ...initialResult,
    products: parseProducts(initialResult.products),
  }));
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState(false);

  // Tracks the query the current `result` reflects, so identical
  // filter changes (e.g. re-selecting the same sort) don't refire.
  const appliedRef = useRef(initialQuery);
  // Aborts the in-flight request when a newer one starts, so a slow
  // response for an old query can never overwrite a newer one.
  const abortRef = useRef<AbortController | null>(null);

  const runSearch = useCallback((query: CatalogQuery) => {
    const applied = appliedRef.current;
    if (applied.q === query.q && applied.category === query.category && applied.sort === query.sort && applied.page === query.page) {
      return;
    }
    appliedRef.current = query;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsLoading(true);
    setError(false);

    const params = new URLSearchParams();
    if (query.q) params.set("q", query.q);
    if (query.category) params.set("category", query.category);
    if (query.sort !== "newest") params.set("sort", query.sort);
    if (query.page > 1) params.set("page", String(query.page));

    fetch(`/api/search?${params.toString()}`, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error("Search request failed");
        return response.json() as Promise<RawCatalogResult>;
      })
      .then((data) => {
        setResult({ ...data, products: parseProducts(data.products) });
        setIsLoading(false);
        const url = catalogUrl(query, data.page);
        window.history.replaceState(window.history.state, "", url);
      })
      .catch((fetchError: unknown) => {
        if (fetchError instanceof DOMException && fetchError.name === "AbortError") return;
        setIsLoading(false);
        setError(true);
      });
  }, []);

  // Skips the effect's very first run: on mount, `debouncedQ`/`category`/
  // `sort` already equal `initialQuery`, and the server already rendered
  // `initialResult` for the full `initialQuery` (including its page, which
  // may not be 1). Without this guard the effect below would still fire
  // once on mount with `page` hardcoded to 1, firing a redundant
  // `/api/search` request that duplicates the SSR data and silently
  // resets the user off a deep-linked page (e.g. `/search?page=3`).
  const isFirstRun = useRef(true);

  // Debounced text search and immediate filter changes both funnel
  // through the same effect, always resetting back to page 1.
  useEffect(() => {
    if (isFirstRun.current) {
      isFirstRun.current = false;
      return;
    }
    runSearch({ q: debouncedQ, category, sort, page: 1 });
  }, [debouncedQ, category, sort, runSearch]);

  const goToPage = (page: number) => {
    runSearch({ q, category, sort, page });
  };

  const hasFilters = q || category || sort !== "newest";
  const clearFilters = () => {
    setQ("");
    setCategory("");
    setSort("newest");
  };

  return (
    <>
      <section className="rounded-3xl border bg-card p-5 sm:p-8">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-primary">Nexora catalog</p>
          <h1 className="mt-2 text-4xl font-black tracking-tight">Find your next object.</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
            Search product names, descriptions, brands, categories, or an exact SKU. Filters stay in the URL so you can return or share them.
          </p>
        </div>
        <form
          action="/search"
          onSubmit={(event) => event.preventDefault()}
          className="mt-5 grid gap-3 md:grid-cols-[1fr_12rem_13rem_auto]"
        >
          <label className="relative">
            <span className="sr-only">Search products</span>
            <SearchIcon className="pointer-events-none absolute left-3 top-3 size-4 text-muted-foreground" />
            <Input
              type="search"
              name="q"
              value={q}
              onChange={(event) => setQ(event.target.value)}
              placeholder="Search name, brand, or category"
              className="pl-9"
              aria-describedby="search-status"
            />
          </label>
          <label>
            <span className="sr-only">Category</span>
            <Select name="category" value={category} onChange={(event) => setCategory(event.target.value)}>
              <option value="">All categories</option>
              {result.categories.map((c) => <option key={c.id} value={c.slug}>{c.name}</option>)}
            </Select>
          </label>
          <label>
            <span className="sr-only">Sort products</span>
            <Select name="sort" value={sort} onChange={(event) => setSort(event.target.value as CatalogSort)}>
              {CATALOG_SORTS.map((s) => <option key={s} value={s}>{sortLabels[s]}</option>)}
            </Select>
          </label>
          <button type="submit" className={buttonVariants({ size: "lg" })}>Apply</button>
        </form>
      </section>

      <section>
        <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-2xl font-bold">
              {q ? `Results for “${q}”` : "All products"}
            </h2>
            <p id="search-status" role="status" aria-live="polite" className="flex items-center gap-1.5 text-sm text-muted-foreground">
              {isLoading ? <Loader2Icon aria-hidden="true" className="size-3.5 animate-spin" /> : null}
              {isLoading ? "Searching…" : `${result.totalProducts} product${result.totalProducts === 1 ? "" : "s"} found`}
            </p>
          </div>
          {hasFilters ? (
            <button type="button" onClick={clearFilters} className={buttonVariants({ variant: "ghost" })}>
              Clear filters
            </button>
          ) : null}
        </div>

        {error ? (
          <div role="alert" className="mb-5 flex items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
            <AlertCircleIcon aria-hidden="true" className="size-4 shrink-0" />
            Something went wrong loading results. Showing the last successful results — try adjusting your search again.
          </div>
        ) : null}

        <div aria-busy={isLoading} className={isLoading ? "opacity-60 transition-opacity" : "transition-opacity"}>
          <ProductList products={result.products} emptyQuery={q} />
        </div>
      </section>

      {result.totalPages > 1 ? (
        <nav aria-label="Product result pages" className="flex items-center justify-between border-t pt-6">
          <Link
            href={catalogUrl({ q, category, sort, page: result.page }, Math.max(1, result.page - 1))}
            aria-disabled={result.page === 1}
            onClick={(event) => {
              event.preventDefault();
              if (result.page > 1) goToPage(result.page - 1);
            }}
            className={buttonVariants({ variant: "outline", className: result.page === 1 ? "pointer-events-none opacity-50" : undefined })}
          >
            Previous
          </Link>
          <span className="text-sm text-muted-foreground">Page {result.page} of {result.totalPages}</span>
          <Link
            href={catalogUrl({ q, category, sort, page: result.page }, Math.min(result.totalPages, result.page + 1))}
            aria-disabled={result.page === result.totalPages}
            onClick={(event) => {
              event.preventDefault();
              if (result.page < result.totalPages) goToPage(result.page + 1);
            }}
            className={buttonVariants({ variant: "outline", className: result.page === result.totalPages ? "pointer-events-none opacity-50" : undefined })}
          >
            Next
          </Link>
        </nav>
      ) : null}
    </>
  );
}
