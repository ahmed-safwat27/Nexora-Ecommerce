import Image from "next/image";
import Link from "next/link";
import { ArrowRightIcon } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Container } from "@/components/ui/container";
import type { Product } from "@/lib/validators";
import type { HomeT } from "@/components/home/home-section";

/**
 * Editorial hero. Text leads on the start side, one real product photograph sits
 * on the end side (logical columns, so it mirrors in RTL). The image is the
 * existing hero product's first image; with no product we keep the existing
 * decorative NX tile instead of inventing imagery.
 */
export function Hero({ heroProduct, t }: { heroProduct: Product | undefined; t: HomeT }) {
  return (
    <section aria-labelledby="hero-heading" className="relative isolate overflow-hidden border-b bg-surface">
      {/* Decorative wash built only from brand tokens, kept at <=12% so text roles stay within their tested tint range. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(70%_60%_at_50%_0%,color-mix(in_oklab,var(--primary)_12%,transparent),transparent),radial-gradient(50%_50%_at_50%_100%,color-mix(in_oklab,var(--accent)_8%,transparent),transparent)]"
      />
      <Container className="grid items-center gap-10 py-12 sm:py-16 lg:grid-cols-12 lg:gap-12 lg:py-24">
        <div className="lg:col-span-7">
          <p className="flex items-center gap-3 text-xs font-semibold uppercase tracking-(--tracking-eyebrow) text-foreground-secondary">
            <span aria-hidden="true" className="h-px w-10 bg-accent" />
            {t.heroBadge}
          </p>
        <h1
          id="hero-heading"
          className="type-display mt-6 max-w-[560px] text-balance !text-[clamp(2.8rem,10vw,5.5rem)] !leading-[0.9] !tracking-[-0.06em] font-black"
        >
          <span className="block">{t.heroTitle}</span>
            <span className="block text-primary-text">{t.heroTitleAccent}</span>
          </h1>          <p className="mt-6 max-w-xl text-lg leading-8 text-foreground-secondary">{t.heroText}</p>
          <div className="mt-10 flex flex-wrap gap-3">
            <Link href="/search" className={buttonVariants({ size: "lg" })}>
              {t.exploreAll} <ArrowRightIcon aria-hidden="true" className="rtl:-scale-x-100" />
            </Link>
            <Link href="/categories" className={buttonVariants({ variant: "outline", size: "lg" })}>
              {t.browseCategories}
            </Link>
          </div>
        </div>

        <div className="relative mx-auto w-full max-w-md lg:col-span-5 lg:max-w-none">
          {/* Offset frame: decorative depth, no content. */}
          <span aria-hidden="true" className="absolute -bottom-4 -end-4 -z-10 size-3/4 rounded-3xl border-2 border-accent" />
          <div className="relative aspect-[4/5] overflow-hidden rounded-3xl border bg-surface-2">
            {heroProduct ? (
              <>
                <Image
                  src={heroProduct.images[0]}
                  alt={heroProduct.name}
                  fill
                  priority
                  sizes="(min-width: 1024px) 40vw, (min-width: 448px) 448px, 100vw"
                  className="object-cover"
                />
                <div className="absolute inset-x-3 bottom-3 rounded-2xl border bg-background/95 p-4 backdrop-blur-sm sm:inset-x-4 sm:bottom-4">
                  <p className="text-xs uppercase tracking-(--tracking-eyebrow) text-muted-foreground">{t.viewing}</p>
                  <Link
                    href={`/product/${heroProduct.slug}`}
                    className="mt-1 flex items-center justify-between gap-4 rounded-sm font-semibold hover:text-primary-text"
                  >
                    <span className="min-w-0 truncate">{heroProduct.name}</span>
                    <ArrowRightIcon aria-hidden="true" className="size-4 shrink-0 rtl:-scale-x-100" />
                  </Link>
                </div>
              </>
            ) : (
              <div aria-hidden="true" className="grid h-full place-items-center">
                <span className="grid size-40 rotate-6 place-items-center rounded-3xl bg-accent text-5xl font-black text-accent-foreground">NX</span>
              </div>
            )}
          </div>
        </div>
      </Container>
    </section>
  );
}
