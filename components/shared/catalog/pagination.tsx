import type { MouseEvent } from "react";
import Link from "next/link";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";

import { buttonVariants } from "@/components/ui/button";
import { buildPageHref, getPaginationItems } from "@/lib/catalog-utils";
import { formatMessage, getIntlLocale, getTranslations, type Locale } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export interface PaginationProps {
  currentPage: number;
  totalPages: number;
  /** Path of the listing, e.g. `/search` or `/categories/shoes`. */
  basePath: string;
  /** Other query parameters to keep on every link (page is ignored). */
  params?: Record<string, string | undefined>;
  locale: Locale;
  /** Accessible name of the `<nav>`; defaults to a generic pagination label. */
  label?: string;
  /**
   * Optional client-side handler (used by the live search listing). The link
   * keeps its real `href`, so middle-click, copy-link and no-JS still work.
   */
  onNavigate?: (page: number, event: MouseEvent<HTMLAnchorElement>) => void;
  className?: string;
}

const control = "min-w-9 pointer-coarse:min-w-(--touch-target) pointer-coarse:h-(--touch-target) h-9 px-3";

/**
 * Previous / numbered / next navigation shared by category and search
 * listings. Renders real links; a disabled control is a plain non-focusable
 * element (not a link), so keyboard users never land on a dead control.
 */
export function Pagination({ currentPage, totalPages, basePath, params = {}, locale, label, onNavigate, className }: PaginationProps) {
  if (totalPages <= 1) return null;
  const t = getTranslations(locale);
  const number = new Intl.NumberFormat(getIntlLocale(locale));
  const current = Math.min(Math.max(1, currentPage), totalPages);
  const hrefFor = (page: number) => buildPageHref(basePath, params, page);
  const handle = (page: number) => onNavigate ? (event: MouseEvent<HTMLAnchorElement>) => onNavigate(page, event) : undefined;
  const items = getPaginationItems(current, totalPages);
  const hasPrevious = current > 1;
  const hasNext = current < totalPages;

  return (
    <nav aria-label={label ?? t.pageNavigation} className={cn("flex flex-wrap items-center justify-between gap-3 border-t pt-6", className)}>
      {hasPrevious ? (
        <Link href={hrefFor(current - 1)} rel="prev" aria-label={t.previousPage} onClick={handle(current - 1)} className={buttonVariants({ variant: "outline", className: control })}>
          <ChevronLeftIcon aria-hidden="true" className="rtl:rotate-180" data-icon="inline-start" />
          {t.previous}
        </Link>
      ) : (
        <span aria-disabled="true" data-disabled="true" className={buttonVariants({ variant: "outline", className: cn(control, "pointer-events-none opacity-50") })}>
          <ChevronLeftIcon aria-hidden="true" className="rtl:rotate-180" data-icon="inline-start" />
          {t.previous}
        </span>
      )}

      <p className="order-last w-full text-center text-sm text-muted-foreground sm:order-none sm:hidden">
        {formatMessage(t.pageOf, { page: number.format(current), total: number.format(totalPages) })}
      </p>

      <ol className="hidden items-center gap-1 sm:flex">
        {items.map((item) => typeof item === "number" ? (
          <li key={item}>
            {item === current ? (
              <span aria-current="page" aria-label={formatMessage(t.currentPageLabel, { page: number.format(item) })} className={buttonVariants({ variant: "default", className: cn(control, "tabular-nums") })}>
                {number.format(item)}
              </span>
            ) : (
              <Link href={hrefFor(item)} aria-label={formatMessage(t.goToPage, { page: number.format(item) })} onClick={handle(item)} className={buttonVariants({ variant: "ghost", className: cn(control, "tabular-nums") })}>
                {number.format(item)}
              </Link>
            )}
          </li>
        ) : (
          <li key={item} aria-hidden="true" className="px-1 text-muted-foreground">…</li>
        ))}
      </ol>

      {hasNext ? (
        <Link href={hrefFor(current + 1)} rel="next" aria-label={t.nextPage} onClick={handle(current + 1)} className={buttonVariants({ variant: "outline", className: control })}>
          {t.next}
          <ChevronRightIcon aria-hidden="true" className="rtl:rotate-180" data-icon="inline-end" />
        </Link>
      ) : (
        <span aria-disabled="true" data-disabled="true" className={buttonVariants({ variant: "outline", className: cn(control, "pointer-events-none opacity-50") })}>
          {t.next}
          <ChevronRightIcon aria-hidden="true" className="rtl:rotate-180" data-icon="inline-end" />
        </span>
      )}
    </nav>
  );
}
