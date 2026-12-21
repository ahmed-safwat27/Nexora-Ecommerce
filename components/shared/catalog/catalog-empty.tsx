import Link from "next/link";
import { SearchXIcon } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { getTranslations, type Locale } from "@/lib/i18n";

interface CatalogEmptyProps {
  query?: string;
  locale: Locale;
}

export function CatalogEmpty({ query, locale }: CatalogEmptyProps) {
  const t = getTranslations(locale);
  return <div className="rounded-2xl border bg-card px-6 py-14 text-center"><SearchXIcon className="mx-auto size-10 text-muted-foreground" /><h2 className="mt-4 text-xl font-semibold">{query ? `${t.nothingMatched} ${query}` : t.noProductsMatchFilters}</h2><p className="mx-auto mt-2 max-w-md text-sm leading-6 text-muted-foreground">{t.tryBroaderSearch}</p><div className="mt-6 flex flex-wrap justify-center gap-3"><Link href="/search" className={buttonVariants()}>{t.clearAndExplore}</Link><Link href="/categories" className={buttonVariants({ variant: "outline" })}>{t.browseCategoriesCatalog}</Link></div></div>;
}