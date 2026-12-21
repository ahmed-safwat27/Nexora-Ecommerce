import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { CatalogSearch } from "@/components/shared/catalog/catalog-search";
import { SearchPageSkeleton } from "@/components/shared/catalog/catalog-skeleton";
import { catalogUrl, getCanonicalCatalogRedirect, getSearchIndexing, getTotalPages, isPageOutOfRange, parseCatalogQuery, type CatalogQuery } from "@/lib/catalog-utils";
import { countCatalogProducts, getCatalogProducts } from "@/lib/actions/product.actions";
import { formatMessage, getTranslations, type Locale } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";
import { convertToPlainObject } from "@/lib/utils";

type SearchParams = Record<string, string | string[] | undefined>;

export async function generateMetadata({ searchParams }: { searchParams: Promise<SearchParams> }): Promise<Metadata> {
  const t = getTranslations(await getLocale());
  const query = parseCatalogQuery(await searchParams);
  const { index, canonical } = getSearchIndexing(query);
  const title = query.page > 1 && index ? `${t.shopProducts} · ${formatMessage(t.pageLabel, { page: String(query.page) })}` : t.shopProducts;
  return {
    title,
    ...(canonical ? { alternates: { canonical } } : {}),
    robots: index ? { index: true, follow: true } : { index: false, follow: true },
  };
}

export default async function SearchPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const locale = await getLocale();
  const t = getTranslations(locale);
  const rawParams = await searchParams;
  const query = parseCatalogQuery(rawParams);

  const canonicalRedirect = getCanonicalCatalogRedirect(rawParams, query);
  if (canonicalRedirect) redirect(canonicalRedirect);

  // Out-of-range redirect is decided with one cheap count BEFORE the
  // <Suspense> below, so it is a real HTTP 307; the results stream afterwards.
  const totalPages = getTotalPages(await countCatalogProducts(query));
  if (isPageOutOfRange(query.page, totalPages)) redirect(catalogUrl(query, totalPages));

  return (
    <div className="space-y-8">
      <Breadcrumbs items={[{ label: t.home, href: "/" }, { label: t.shop }]} />
      <Suspense fallback={<SearchPageSkeleton label={t.loadingCatalog} />}>
        <SearchResults query={query} locale={locale} />
      </Suspense>
    </div>
  );
}

async function SearchResults({ query, locale }: { query: CatalogQuery; locale: Locale }) {
  const result = await getCatalogProducts(query);
  return <CatalogSearch initialQuery={query} initialResult={convertToPlainObject(result)} locale={locale} />;
}
