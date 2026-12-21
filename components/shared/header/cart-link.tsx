"use client";

import Link from "next/link";
import { ShoppingBagIcon } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { useCartCount } from "@/components/shared/cart-count-context";
import { cartBadge } from "@/lib/cart-badge";
import { formatNumber } from "@/lib/format";
import { formatCount, getTranslations, type Locale } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/**
 * Header cart entry. The visible badge is capped at "99+" but the accessible
 * name always carries the real number of units, localized with CLDR plurals.
 * Badge position uses logical offsets, so it sits on the correct corner in
 * both LTR and RTL.
 */
export default function CartLink({ locale, className }: { locale: Locale; className?: string }) {
  const { count } = useCartCount();
  const t = getTranslations(locale);
  const badge = cartBadge(count);
  const label = badge.visible ? formatCount(locale, "cartLabel", count) : t.shoppingCart;

  return (
    <span className={cn("relative inline-flex", className)}>
      <Link
        href="/cart"
        aria-label={label}
        className={buttonVariants({ variant: "ghost", size: "icon", className: "pointer-coarse:size-11" })}
      >
        <ShoppingBagIcon className="size-5" aria-hidden="true" />
      </Link>
      {badge.visible ? (
        <span
          aria-hidden="true"
          dir="ltr"
          data-testid="cart-count-badge"
          className="pointer-events-none absolute -top-0.5 -end-0.5 grid h-5 min-w-5 place-items-center rounded-full bg-primary px-1 text-[0.6875rem] leading-none font-semibold text-primary-foreground tabular-nums ring-2 ring-background"
        >
          {formatNumber(locale, badge.value)}
          {badge.overflow ? "+" : ""}
        </span>
      ) : null}
      {/* Polite live region: content present at load is not announced, later changes are. */}
      <span role="status" className="sr-only">{label}</span>
    </span>
  );
}
