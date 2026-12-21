import Link from "next/link";
import { ArrowUpRightIcon } from "lucide-react";
import ProductPrice from "@/components/shared/product/product-price";
import { AvailabilityBadge } from "@/components/shared/catalog/availability-badge";
import { getProductPriceLabel, getSaleInfo, isNewProduct } from "@/lib/product-presentation";
import type { Product } from "@/lib/validators";
import { AspectRatioImage } from "@/components/ui/image";
import { Badge } from "@/components/ui/container";
import { formatMessage, getIntlLocale, getTranslations, type Locale } from "@/lib/i18n";

interface ProductCardProps {
  product: Product;
  locale: Locale;
}

/**
 * Product card with exactly one navigation link to the product.
 *
 * The product name is the only link to `/product/[slug]`; its `::after`
 * stretches over the whole card so the image and text remain clickable
 * ("stretched link"), while keyboard users get one tab stop and screen
 * readers hear the name once. The image is decorative (`alt=""`) because
 * the adjacent link text already names the product. The category link is a
 * different destination and sits above the stretched area (`z-10`).
 *
 * Images use `contain` inside a padded, tinted frame: merchant photos have
 * arbitrary aspect ratios and must stay fully visible, so the frame — not
 * the photo — is what gets a finished look.
 */
export default function ProductCard({ product, locale }: ProductCardProps) {
  const pricing = getProductPriceLabel(product.variants);
  const sale = pricing ? getSaleInfo(pricing.price, pricing.compareAtPrice) : null;
  const isNew = product.createdAt && isNewProduct(product.createdAt);
  const t = getTranslations(locale);
  const saleLabel = sale
    ? sale.percentOff
      ? formatMessage(t.percentOff, { percent: new Intl.NumberFormat(getIntlLocale(locale), { style: "percent" }).format(sale.percentOff / 100) })
      : t.sale
    : null;

  return (
    <article className="group relative flex min-w-0 flex-col" data-testid="product-card">
      <div className="relative aspect-[4/5] overflow-hidden rounded-xl border bg-muted">
        <AspectRatioImage
          src={product.images[0]}
          alt=""
          aspectRatio="4/5"
          objectFit="contain"
          imageClassName="p-3 sm:p-4"
          sizes="(min-width: 1280px) 280px, (min-width: 768px) 30vw, 50vw"
          className="bg-gradient-to-b from-background/40 to-transparent transition duration-300 group-hover:scale-[1.025]"
        />
        <AvailabilityBadge stock={product.stock} locale={locale} className="absolute start-3 top-3 bg-background/90 backdrop-blur-sm" />
        {isNew && (
          <Badge variant="accent" className="absolute end-3 top-3">
            {t.newBadge}
          </Badge>
        )}
        {saleLabel ? (
          <Badge variant="destructive" className="absolute start-3 bottom-3" >
            {saleLabel}
          </Badge>
        ) : null}
        <span aria-hidden="true" className="absolute bottom-3 end-3 grid size-10 translate-y-2 place-items-center rounded-full bg-foreground text-background opacity-0 transition group-hover:translate-y-0 group-hover:opacity-100 group-focus-within:translate-y-0 group-focus-within:opacity-100">
          <ArrowUpRightIcon className="size-4 rtl:-scale-x-100" />
        </span>
      </div>
      <div className="flex flex-1 flex-col pt-4">
        <Link
          href={`/categories/${product.categorySlug}`}
          dir="auto"
          className="relative z-10 -my-1 w-fit py-1 text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground hover:text-primary-text pointer-coarse:-my-2.5 pointer-coarse:py-2.5"
        >
          {product.category}
        </Link>
        <h3 className="mt-1 line-clamp-2 font-semibold leading-snug" dir="auto">
          <Link
            href={`/product/${product.slug}`}
            className="outline-none after:absolute after:inset-0 after:rounded-xl after:content-[''] hover:text-primary-text focus-visible:after:outline-2 focus-visible:after:outline-offset-4 focus-visible:after:outline-ring"
          >
            {product.name}
          </Link>
        </h3>
        {product.shortDescription ? (
          <p dir="auto" className="mt-2 line-clamp-2 text-sm leading-5 text-muted-foreground">
            {product.shortDescription}
          </p>
        ) : null}
        <div className="mt-auto pt-3">
          {pricing ? (
            <ProductPrice
              value={pricing.price}
              compareAt={pricing.compareAtPrice}
              prefix={pricing.varies ? t.from : undefined}
              locale={locale}
              className="text-lg"
            />
          ) : null}
        </div>
      </div>
    </article>
  );
}
