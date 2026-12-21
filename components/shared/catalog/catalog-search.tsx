"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type MouseEvent } from "react";
import { AlertCircleIcon, Loader2Icon, SearchIcon } from "lucide-react";

import { Pagination } from "@/components/shared/catalog/pagination";
import ProductList from "@/components/shared/product/product-list";
import { buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { CATALOG_SORTS, type CatalogQuery, type CatalogSort } from "@/lib/catalog-utils";
import {
  CatalogSearchController,
  type RawCatalogResult,
} from "@/lib/catalog-search-controller";
import { formatProductsFound, getTranslations, type Locale, type TranslationKey } from "@/lib/i18n";

const sortLabelKeys: Record<CatalogSort, TranslationKey> = {
  newest: "sortNewest",
  "price-low": "sortPriceLow",
  "price-high": "sortPriceHigh",
};

async function fetchJson(url: string, signal: AbortSignal): Promise<RawCatalogResult> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error("Search request failed");
  return (await response.json()) as RawCatalogResult;
}

function replaceUrl(url: string) {
  window.history.replaceState(window.history.state, "", url);
}

/**
 * Live catalog listing. All search state lives in a `CatalogSearchController`
 * (see lib/catalog-search-controller.ts); this component only renders it.
 *
 * The server page passes `initialQuery`/`initialResult` for the current URL.
 * When the server renders a *new* snapshot while this component stays
 * mounted (e.g. the header search is submitted while already on `/search`),
 * the controller adopts it, so the input, results and URL never disagree.
 */
export function CatalogSearch({
  initialQuery,
  initialResult,
  locale,
}: {
  initialQuery: CatalogQuery;
  initialResult: RawCatalogResult;
  locale: Locale;
}) {
  const t = getTranslations(locale);
  const [controller] = useState(() => new CatalogSearchController(initialQuery, initialResult, { fetchJson, replaceUrl }));
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);

  useEffect(() => { controller.adoptServer(initialQuery, initialResult); }, [controller, initialQuery, initialResult]);
  useEffect(() => () => controller.dispose(), [controller]);

  const { q, category, sort, result, applied, isLoading, error } = state;

  // After a page change, bring the new results into view and move focus to
  // the results heading so keyboard and screen-reader users start there.
  const headingRef = useRef<HTMLHeadingElement>(null);
  const pageChangeRequested = useRef(false);
  useEffect(() => {
    if (!pageChangeRequested.current || isLoading) return;
    pageChangeRequested.current = false;
    headingRef.current?.scrollIntoView({ block: "start" });
    headingRef.current?.focus({ preventScroll: true });
  }, [result, isLoading]);

  const onNavigate = (page: number, event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    pageChangeRequested.current = true;
    controller.goToPage(page);
  };

  const hasFilters = q || category || sort !== "newest";
  const pagerParams = { q: applied.q, category: applied.category, sort: applied.sort === "newest" ? undefined : applied.sort };

  return (
    <>
      <section className="rounded-3xl border bg-card p-5 sm:p-8">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-primary-text">{t.catalogEyebrow}</p>
          <h1 className="mt-2 text-4xl font-black tracking-tight">{t.catalogTitle}</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">
            {t.catalogIntro}
          </p>
        </div>
        <form
          action="/search"
          onSubmit={(event) => { event.preventDefault(); controller.flush(); }}
          className="mt-5 grid gap-3 md:grid-cols-2 lg:grid-cols-[1fr_12rem_13rem_auto]"
        >
          <label className="relative md:col-span-2 lg:col-span-1">
            <span className="sr-only">{t.searchProducts}</span>
            <SearchIcon aria-hidden="true" className="pointer-events-none absolute start-3 top-3 pointer-coarse:top-3.5 size-4 text-muted-foreground" />
            <Input
              type="search"
              name="q"
              value={q}
              onChange={(event) => controller.setQuery(event.target.value)}
              placeholder={t.searchNameBrandCategory}
              className="ps-9"
              aria-describedby="search-status"
            />
          </label>
          <label>
            <span className="sr-only">{t.categories}</span>
            <Select name="category" value={category} onChange={(event) => controller.setCategory(event.target.value)}>
              <option value="">{t.allCategories}</option>
              {result.categories.map((c) => <option key={c.id} value={c.slug}>{c.name}</option>)}
            </Select>
          </label>
          <label>
            <span className="sr-only">{t.sortProducts}</span>
            <Select name="sort" value={sort} onChange={(event) => controller.setSort(event.target.value as CatalogSort)}>
              {CATALOG_SORTS.map((s) => <option key={s} value={s}>{t[sortLabelKeys[s]]}</option>)}
            </Select>
          </label>
          <button type="submit" className={buttonVariants({ size: "lg", className: "md:col-span-2 lg:col-span-1" })}>{t.apply}</button>
        </form>
      </section>

      <section>
        <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 ref={headingRef} tabIndex={-1} dir="auto" className="text-2xl font-bold outline-none">
              {applied.q ? `${t.resultsFor} “${applied.q}”` : t.allProducts}
            </h2>
            <p id="search-status" role="status" aria-live="polite" className="flex items-center gap-1.5 text-sm text-muted-foreground">
              {isLoading ? <Loader2Icon aria-hidden="true" className="size-3.5 animate-spin" /> : null}
              {isLoading ? t.searching : formatProductsFound(locale, result.totalProducts)}
            </p>
          </div>
          {hasFilters ? (
            <button type="button" onClick={() => controller.clearFilters()} className={buttonVariants({ variant: "ghost" })}>
              {t.clearFilters}
            </button>
          ) : null}
        </div>

        {error ? (
          <div role="alert" className="mb-5 flex items-center gap-2 rounded-xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive-text">
            <AlertCircleIcon aria-hidden="true" className="size-4 shrink-0" />
            {t.searchLoadError}
          </div>
        ) : null}

        <div aria-busy={isLoading} className={isLoading ? "opacity-60 transition-opacity" : "transition-opacity"}>
          <ProductList products={result.products} emptyQuery={applied.q} locale={locale} />
        </div>
      </section>

      <Pagination
        currentPage={result.page}
        totalPages={result.totalPages}
        basePath="/search"
        params={pagerParams}
        locale={locale}
        label={t.productResultPages}
        onNavigate={onNavigate}
      />
    </>
  );
}
