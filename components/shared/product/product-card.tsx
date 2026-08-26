import Link from "next/link";
import { ArrowUpRightIcon } from "lucide-react";
import ProductPrice from "@/components/shared/product/product-price";
import { AvailabilityBadge } from "@/components/shared/catalog/availability-badge";
import { getProductPriceLabel, isNewProduct } from "@/lib/product-presentation";
import type { Product } from "@/lib/validators";
import { AspectRatioImage } from "@/components/ui/image";
import { Badge } from "@/components/ui/container";

export default function ProductCard({ product }: { product: Product }) {
  const pricing = getProductPriceLabel(product.variants);
  const isNew = product.createdAt && isNewProduct(product.createdAt);

  return (
    <article className="group flex min-w-0 flex-col">
      <Link
        href={`/product/${product.slug}`}
        className="relative block aspect-[4/5] overflow-hidden rounded-xl border bg-muted focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
      >
        <AspectRatioImage
          src={product.images[0]}
          alt={product.name}
          aspectRatio="4/5"
          sizes="(min-width: 1280px) 280px, (min-width: 768px) 30vw, 50vw"
          className="transition duration-300 group-hover:scale-[1.025]"
        />
        <AvailabilityBadge stock={product.stock} className="absolute left-3 top-3 bg-background/90 backdrop-blur-sm" />
        {isNew && (
          <Badge variant="accent" className="absolute right-3 top-3">
            NEW
          </Badge>
        )}
        <span className="absolute bottom-3 right-3 grid size-10 translate-y-2 place-items-center rounded-full bg-foreground text-background opacity-0 transition group-hover:translate-y-0 group-hover:opacity-100 group-focus-within:translate-y-0 group-focus-within:opacity-100">
          <ArrowUpRightIcon className="size-4" />
          <span className="sr-only">View {product.name}</span>
        </span>
      </Link>
      <div className="flex flex-1 flex-col pt-4">
        <Link
          href={`/categories/${product.categorySlug}`}
          className="w-fit text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground hover:text-primary"
        >
          {product.category}
        </Link>
        <Link
          href={`/product/${product.slug}`}
          className="mt-1 line-clamp-2 font-semibold leading-snug hover:text-primary"
        >
          {product.name}
        </Link>
        {product.shortDescription ? (
          <p className="mt-2 line-clamp-2 text-sm leading-5 text-muted-foreground">
            {product.shortDescription}
          </p>
        ) : null}
        <div className="mt-auto pt-3">
          {pricing ? (
            <ProductPrice
              value={pricing.price}
              compareAt={pricing.compareAtPrice}
              prefix={pricing.varies ? "From" : undefined}
              className="text-lg"
            />
          ) : null}
        </div>
      </div>
    </article>
  );
}
