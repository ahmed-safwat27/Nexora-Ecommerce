import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRightIcon } from "lucide-react";
import { getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";
import ProductList from "@/components/shared/product/product-list";
import { buttonVariants } from "@/components/ui/button";
import { getActiveCategories, getFeaturedProducts, getLatestProducts } from "@/lib/actions/product.actions";
import { Hero } from "@/components/home/hero";
import { CategoryShowcase } from "@/components/home/category-showcase";
import { BrandStory } from "@/components/home/brand-story";
import { HomeCta } from "@/components/home/home-cta";
import { HomeSection, SectionHeader } from "@/components/home/home-section";

export async function generateMetadata(): Promise<Metadata> {
  const t = getTranslations(await getLocale());
  return { title: t.homeTitle, description: t.homeDescription, alternates: { canonical: "/" } };
}

/**
 * Homepage. It lives in the `(home)` route group, whose layout does not wrap
 * content in the shared `Container`, so each section below is a full-width band
 * that centers its own content (see components/home/*).
 */
export default async function HomePage() {
  const [categories, featured, latest] = await Promise.all([getActiveCategories(), getFeaturedProducts(), getLatestProducts()]);
  const heroProduct = featured[0] ?? latest[0];

  const locale = await getLocale();
  const t = getTranslations(locale);

  return (
    <>
      <Hero heroProduct={heroProduct} t={t} />

      {categories.length ? <CategoryShowcase categories={categories} t={t} /> : null}

      {featured.length ? (
        <HomeSection labelledBy="featured-heading" className="pt-0 sm:pt-0 lg:pt-0">
          <SectionHeader
            id="featured-heading"
            title={t.featured}
            action={
              <div className="flex items-center gap-4">
                {/* Restored from the pre-3C ProductList header: the number of products rendered below, labelled with t.viewing. */}
                <p className="text-sm text-muted-foreground">
                  {featured.length} {t.viewing}
                </p>
                <Link href="/search" className={buttonVariants({ variant: "ghost" })}>
                  {t.viewAll} <ArrowRightIcon aria-hidden="true" className="rtl:-scale-x-100" />
                </Link>
              </div>
            }
          />
          {/* At most four featured products: 2 columns until lg avoids an orphaned row at md. */}
          <ProductList products={featured} locale={locale} className="md:grid-cols-2 lg:grid-cols-4" />
        </HomeSection>
      ) : null}

      <BrandStory t={t} />

      <HomeSection labelledBy="newest-heading" band>
        <SectionHeader
          id="newest-heading"
          eyebrow={t.recentlyReleased}
          eyebrowClassName="text-accent-text"
          title={t.newestObjects}
          action={
            <Link href="/search?sort=newest" className={buttonVariants({ variant: "ghost" })}>
              {t.shopNewest} <ArrowRightIcon aria-hidden="true" className="rtl:-scale-x-100" />
            </Link>
          }
        />
        <ProductList products={latest} locale={locale} />
      </HomeSection>

      <HomeCta t={t} />
    </>
  );
}
