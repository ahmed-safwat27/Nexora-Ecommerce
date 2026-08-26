import type { Product } from "@/lib/validators";

type SellableVariant = Product["variants"][number];

export function getAvailability(stock: number): { label: "Out of stock" | "Low stock" | "In stock"; tone: "unavailable" | "warning" | "available" } {
  if (stock <= 0) return { label: "Out of stock", tone: "unavailable" };
  if (stock <= 5) return { label: "Low stock", tone: "warning" };
  return { label: "In stock", tone: "available" };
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
 * via `react-hooks/purity`) flags it there. This plain helper — not a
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
