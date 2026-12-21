import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound, redirect } from "next/navigation";
import { ArrowRightIcon } from "lucide-react";
import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { Pagination } from "@/components/shared/catalog/pagination";
import ProductList from "@/components/shared/product/product-list";
import { buttonVariants } from "@/components/ui/button";
import { ProductGridSkeleton } from "@/components/shared/catalog/catalog-skeleton";
import { countCatalogProducts, getCatalogProducts } from "@/lib/actions/product.actions";
import type { CatalogQuery } from "@/lib/catalog-utils";
import { categoryUrl, getTotalPages, isPageOutOfRange, normalizePage } from "@/lib/catalog-utils";
import { prisma } from "@/lib/prisma";
import { slugSchema } from "@/lib/validators";
import { formatCount, formatMessage, getTranslations, type Locale } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";

type SearchParams = Record<string, string | string[] | undefined>;
type Props = { params: Promise<{ slug: string }>; searchParams: Promise<SearchParams> };

async function categoryFor(slug: string) {
  const parsed = slugSchema.safeParse(slug);
  return parsed.success
    ? prisma.category.findFirst({ where: { slug: parsed.data, status: "ACTIVE" }, select: { name: true, description: true, slug: true } })
    : null;
}

const firstValue = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const t = getTranslations(await getLocale());
  const category = await categoryFor((await params).slug);
  if (!category) return { title: t.categoryNotFound };
  const page = normalizePage(firstValue((await searchParams).page));
  const title = page > 1 ? `${category.name} · ${formatMessage(t.pageLabel, { page: String(page) })}` : category.name;
  return {
    title,
    description: category.description ?? formatMessage(t.shopCategoryAt, { category: category.name }),
    // Self-canonical per page: page 1 is the bare category URL, later pages
    // keep `?page=N` so each page of results is indexable on its own.
    alternates: { canonical: categoryUrl(category.slug, page) },
    openGraph: { title: `${category.name} | Nexora`, description: category.description ?? formatMessage(t.exploreCategoryAt, { category: category.name }) },
  };
}

export default async function CategoryPage({ params, searchParams }: Props) {
  const category = await categoryFor((await params).slug);
  if (!category) notFound();

  const rawPage = firstValue((await searchParams).page);
  const requestedPage = normalizePage(rawPage);
  // Canonicalise malformed values (`abc`, `0`, `-3`, `01`) and an explicit
  // `?page=1` to the same URL the pager links to.
  if (rawPage !== undefined && rawPage !== (requestedPage > 1 ? String(requestedPage) : undefined)) {
    redirect(categoryUrl(category.slug, requestedPage));
  }

  // Decide redirects with one cheap count BEFORE the first <Suspense> below,
  // so they are real HTTP 307s. The product query itself streams afterwards.
  const query = { q: "", category: category.slug, sort: "newest", page: requestedPage } as const;
  const totalProducts = await countCatalogProducts(query);
  const totalPages = getTotalPages(totalProducts);
  if (isPageOutOfRange(requestedPage, totalPages)) redirect(categoryUrl(category.slug, totalPages));

  const locale = await getLocale();
  const t = getTranslations(locale);
  return (
    <section className="space-y-8">
      <Breadcrumbs items={[{ label: t.home, href: "/" }, { label: t.categories, href: "/categories" }, { label: category.name }]} />
      <header className="grid gap-6 overflow-hidden rounded-3xl border bg-card p-7 sm:p-10 lg:grid-cols-[1fr_auto] lg:items-end">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-primary-text">{t.nexoraCategory}</p>
          <h1 dir="auto" className="mt-3 text-4xl font-black tracking-tight sm:text-5xl">{category.name}</h1>
          <p dir="auto" className="mt-4 max-w-2xl leading-7 text-muted-foreground">{category.description ?? formatMessage(t.exploreActiveCategory, { category: category.name })}</p>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-sm text-muted-foreground">{formatCount(locale, "productsCount", totalProducts)}</span>
          <Link href={`/search?category=${encodeURIComponent(category.slug)}`} className={buttonVariants({ variant: "outline" })}>{t.filterAndSort} <ArrowRightIcon className="rtl:rotate-180" /></Link>
        </div>
      </header>
      <h2 className="sr-only">{t.productsHeading}</h2>
      <Suspense fallback={<ProductGridSkeleton label={t.loadingCategory} />}>
        <CategoryResults query={query} slug={category.slug} locale={locale} label={t.productResultPages} />
      </Suspense>
    </section>
  );
}

async function CategoryResults({ query, slug, locale, label }: { query: CatalogQuery; slug: string; locale: Locale; label: string }) {
  const result = await getCatalogProducts(query);
  return (
    <>
      <ProductList products={result.products} locale={locale} />
      <Pagination currentPage={result.page} totalPages={result.totalPages} basePath={categoryUrl(slug)} locale={locale} label={label} />
    </>
  );
}
