import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PackageCheckIcon, ShieldCheckIcon } from "lucide-react";
import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import ProductImages from "@/components/shared/product/product-images";
import AddToCart from "@/components/shared/product/add-to-cart";
import ProductList from "@/components/shared/product/product-list";
import { getProductBySlug, getRelatedProducts } from "@/lib/actions/product.actions";
import { getLeadDescription } from "@/lib/product-presentation";
import { formatMessage, getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const t = getTranslations(await getLocale());
  const product = await getProductBySlug((await params).slug);
  if (!product) return { title: t.productNotFound };
  // Product name/description are merchant-supplied content and stay as authored.
  const description = product.shortDescription?.trim() || product.description;
  return {
    title: product.name,
    description,
    alternates: { canonical: `/product/${product.slug}` },
    openGraph: { title: product.name, description, type: "website", images: product.images.map((url) => ({ url, alt: product.name })) },
  };
}

export default async function ProductPage({ params }: Props) {
  const product = await getProductBySlug((await params).slug);
  if (!product) notFound();
  const locale = await getLocale();
  const t = getTranslations(locale);
  const lead = getLeadDescription(product.shortDescription, product.description);
  const related = await getRelatedProducts(product.categorySlug, product.slug);

  return (
    <article className="space-y-12">
      <Breadcrumbs
        items={[
          { label: t.home, href: "/" },
          { label: t.categories, href: "/categories" },
          { label: product.category, href: `/categories/${product.categorySlug}` },
          { label: product.name },
        ]}
      />
      <div className="grid gap-8 lg:grid-cols-[1.08fr_0.92fr] lg:gap-12">
        <ProductImages images={product.images} alt={product.name} />
        <div className="flex flex-col">
          <Link href={`/categories/${product.categorySlug}`} dir="auto" className="w-fit text-xs font-semibold uppercase tracking-[0.2em] text-primary-text">{product.category}</Link>
          <h1 dir="auto" className="mt-3 text-4xl font-black tracking-tight sm:text-5xl">{product.name}</h1>
          <p dir="auto" className="mt-2 text-sm text-muted-foreground">{formatMessage(t.byBrand, { brand: product.brand })}</p>
          {lead ? <p dir="auto" className="mt-6 max-w-xl text-base leading-7 text-muted-foreground">{lead}</p> : null}
          <div className="mt-6 rounded-2xl border bg-card p-5 sm:p-6"><AddToCart product={product} /></div>
          <div className="mt-5 grid gap-3 sm:grid-cols-2">
            <div className="flex gap-3 rounded-xl border p-4">
              <ShieldCheckIcon className="size-5 shrink-0 text-primary" />
              <p className="text-sm text-muted-foreground"><span className="block font-medium text-foreground">{t.verifiedBeforeOrdering}</span>{t.verifiedBeforeOrderingText}</p>
            </div>
            <div className="flex gap-3 rounded-xl border p-4">
              <PackageCheckIcon className="size-5 shrink-0 text-secondary" />
              <p className="text-sm text-muted-foreground"><span className="block font-medium text-foreground">{t.clearDeliveryHandoff}</span>{t.clearDeliveryHandoffText}</p>
            </div>
          </div>
        </div>
      </div>
      <div className="border-t pt-10">
        <section aria-labelledby="description-heading">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-muted-foreground">{t.theObject}</p>
          <h2 id="description-heading" className="mt-2 text-2xl font-bold">{t.description}</h2>
          <p dir="auto" className="mt-4 max-w-3xl whitespace-pre-line leading-7 text-muted-foreground">{product.description}</p>
        </section>
      </div>
      {related.length ? (
        <section aria-labelledby="related-heading" className="border-t pt-10">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-secondary-text">{t.keepExploring}</p>
          <h2 id="related-heading" className="mt-2 text-2xl font-bold tracking-tight">{formatMessage(t.moreFromCategory, { category: product.category })}</h2>
          <div className="mt-6"><ProductList products={related} locale={locale} /></div>
        </section>
      ) : null}
    </article>
  );
}
