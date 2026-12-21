import type { Product } from "@/lib/validators";
import { getTranslations, type Locale } from "@/lib/i18n";
import { LOW_STOCK_THRESHOLD } from "@/lib/constants";

type SellableVariant = Product["variants"][number];

export function getAvailability(stock: number, locale: Locale = "en"): { label: string; tone: "unavailable" | "warning" | "available" } {
  const t = getTranslations(locale);
  if (stock <= 0) return { label: t.outOfStockLabel, tone: "unavailable" };
  if (stock <= LOW_STOCK_THRESHOLD) return { label: t.lowStock, tone: "warning" };
  return { label: t.inStock, tone: "available" };
}

export function getDefaultVariant(variants: SellableVariant[]): SellableVariant | undefined {
  const active = variants.filter((variant) => variant.status === "ACTIVE");
  const available = active.filter((variant) => variant.stock > 0);
  return available.find((variant) => variant.isDefault) ?? available[0] ?? active.find((variant) => variant.isDefault) ?? active[0];
}

const NEW_PRODUCT_WINDOW_MS = 5 * 24 * 60 * 60 * 1000; // 5 days

/**
 * Whether a product was created within the last 5 days.
 *
 * Deliberately not called from component render bodies: reading the
 * current time is an impure operation, and React's purity rule (enforced
 * via react-hooks/purity) flags it there. This plain helper — not a
 * component or hook — is the correct place for it.
 */
export function isNewProduct(createdAt: Date): boolean {
  return Date.now() - createdAt.getTime() < NEW_PRODUCT_WINDOW_MS;
}

export function getProductPriceLabel(variants: SellableVariant[]): { price: string; compareAtPrice: string | null; varies: boolean } | null {
  const active = variants.filter((variant) => variant.status === "ACTIVE");
  if (!active.length) return null;
  const purchasable = active.filter((variant) => variant.stock > 0);
  const presented = purchasable.length ? purchasable : active;
  const prices = presented.map((variant) => Number(variant.price));
  const minimum = Math.min(...prices);
  const selected = presented.find((variant) => variant.isDefault) ?? presented[0];
  return {
    price: minimum.toFixed(2),
    compareAtPrice: Number(selected.price) === minimum ? selected.compareAtPrice : null,
    varies: new Set(prices).size > 1,
  };
}

/**
 * Sale information derived only from stored data: a sale exists when a
 * compare-at price is strictly greater than the price actually charged.
 * The percentage is rounded down to a whole number and omitted when it
 * would be under 1%. Nothing is invented or stored.
 */
export function getSaleInfo(price: string, compareAtPrice: string | null | undefined): { percentOff: number | null } | null {
  const current = Number(price);
  const previous = Number(compareAtPrice);
  if (!compareAtPrice || !Number.isFinite(current) || !Number.isFinite(previous) || current < 0 || previous <= current) return null;
  const percent = Math.floor(((previous - current) / previous) * 100);
  return { percentOff: percent >= 1 ? percent : null };
}

/** Short description to show above the fold: only when it adds something to the full description. */
export function getLeadDescription(shortDescription: string | null | undefined, description: string): string | null {
  const short = shortDescription?.trim();
  if (!short) return null;
  return short === description.trim() ? null : short;
}
