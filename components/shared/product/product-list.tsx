import ProductCard from "@/components/shared/product/product-card";
import { CatalogEmpty } from "@/components/shared/catalog/catalog-empty";
import { cn } from "@/lib/utils";
import type { Product } from "@/lib/validators";
import { getTranslations, type Locale } from "@/lib/i18n";

interface ProductListProps {
  title?: string;
  products: Product[];
  className?: string;
  emptyQuery?: string;
  locale: Locale;
}

export default function ProductList({ title, products, className, emptyQuery, locale }: ProductListProps) {
  const t = getTranslations(locale);
  if (!products.length) return <CatalogEmpty query={emptyQuery} locale={locale} />;
  return <section>{title ? <div className="mb-6 flex items-end justify-between gap-4"><h2 className="text-2xl font-bold tracking-tight sm:text-3xl">{title}</h2><p className="text-sm text-muted-foreground">{products.length} {t.viewing}</p></div> : null}<div className={cn("grid grid-cols-2 gap-x-3 gap-y-8 sm:gap-x-5 md:grid-cols-3 xl:grid-cols-4", className)}>{products.map((product) => <ProductCard key={product.id} product={product} locale={locale} />)}</div></section>;
}