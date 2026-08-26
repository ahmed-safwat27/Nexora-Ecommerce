import ProductCard from "@/components/shared/product/product-card";
import { CatalogEmpty } from "@/components/shared/catalog/catalog-empty";
import { cn } from "@/lib/utils";
import type { Product } from "@/lib/validators";
export default function ProductList({ title, products, className, emptyQuery }: { title?: string; products: Product[]; className?: string; emptyQuery?: string }) {
  if (!products.length) return <CatalogEmpty query={emptyQuery} />;
  return <section>{title ? <div className="mb-6 flex items-end justify-between gap-4"><h2 className="text-2xl font-bold tracking-tight sm:text-3xl">{title}</h2><p className="text-sm text-muted-foreground">{products.length} objects</p></div> : null}<div className={cn("grid grid-cols-2 gap-x-3 gap-y-8 sm:gap-x-5 md:grid-cols-3 xl:grid-cols-4", className)}>{products.map((product) => <ProductCard key={product.id} product={product} />)}</div></section>;
}
