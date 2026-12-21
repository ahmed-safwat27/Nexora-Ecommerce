import Link from "next/link";
import { ArrowRightIcon } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { Container } from "@/components/ui/container";
import type { HomeT } from "@/components/home/home-section";

/**
 * Closing call to action on an inverted band (bg-foreground / text-background).
 * The global focus colour is tuned for ordinary surfaces, so interactive
 * elements here draw their focus indicator in the band's contrasting colour.
 */
export function HomeCta({ t }: { t: HomeT }) {
  return (
    <section aria-labelledby="home-cta-heading" className="bg-foreground text-background">
      <Container className="flex flex-col items-start gap-8 py-14 sm:py-16 md:flex-row md:items-center md:justify-between">
        <div className="max-w-2xl">
          <p className="flex items-center gap-3 text-xs font-semibold uppercase tracking-(--tracking-eyebrow) text-background/80">
            <span aria-hidden="true" className="h-px w-8 bg-accent" />
            {t.continueExploring}
          </p>
          <h2 id="home-cta-heading" className="type-page mt-4 text-balance">
            {t.findObjectFeelsLikeYours}
          </h2>
        </div>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <Link
            href="/search"
            className={buttonVariants({ variant: "secondary", size: "lg", className: "focus-visible:border-background focus-visible:ring-background" })}
          >
            {t.openTheCatalog} <ArrowRightIcon aria-hidden="true" className="rtl:-scale-x-100" />
          </Link>
          <Link
            href="/categories"
            className="rounded-sm py-2 text-sm font-medium underline underline-offset-4 hover:no-underline focus-visible:outline-background"
          >
            {t.browseCategories}
          </Link>
        </div>
      </Container>
    </section>
  );
}
