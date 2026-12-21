import Link from "next/link";
import { ArrowUpRightIcon } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { HomeSection, SectionHeader, type HomeT } from "@/components/home/home-section";

export interface ShowcaseCategory {
  id: string;
  name: string;
  slug: string;
  description: string | null;
}

// Fill + matching *-foreground pairs (contrast-tested in tests/contrast.test.ts).
const ACCENTS = [
  "bg-primary text-primary-foreground",
  "bg-secondary text-secondary-foreground",
  "bg-accent text-accent-foreground",
] as const;

/**
 * Category discovery. Categories carry no imagery in the data model, so the
 * tiles are typographic: the whole tile is the link, the circle is the visual
 * "go" affordance. Names and descriptions come straight from the category records.
 */
export function CategoryShowcase({ categories, t }: { categories: ShowcaseCategory[]; t: HomeT }) {
  return (
    <HomeSection labelledBy="category-heading">
      <SectionHeader
        id="category-heading"
        eyebrow={t.findYourDirection}
        title={t.exploreByCategory}
        action={
          <Link href="/categories" className={buttonVariants({ variant: "ghost" })}>
            {t.viewAll} <ArrowUpRightIcon aria-hidden="true" className="rtl:-scale-x-100" />
          </Link>
        }
      />
      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {categories.slice(0, 4).map((category, index) => (
          <li key={category.id} className="flex">
            <Link
              href={`/categories/${category.slug}`}
              className="group flex min-h-56 w-full flex-col justify-between gap-10 rounded-3xl border bg-surface p-6 transition-colors duration-(--duration-base) hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
            >
              <div className="flex items-start justify-between gap-4">
                <span aria-hidden="true" dir="ltr" className="type-meta">
                  {String(index + 1).padStart(2, "0")}
                </span>
                <span
                  aria-hidden="true"
                  className={`grid size-11 shrink-0 place-items-center rounded-full transition-transform duration-(--duration-base) group-hover:-translate-y-0.5 ${ACCENTS[index % ACCENTS.length]}`}
                >
                  <ArrowUpRightIcon className="size-5 rtl:-scale-x-100" />
                </span>
              </div>
              <div>
                <h3 className="text-xl font-bold">{category.name}</h3>
                <p className="mt-2 line-clamp-2 text-sm leading-6 text-muted-foreground">{category.description ?? t.categoryDescription}</p>
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </HomeSection>
  );
}
