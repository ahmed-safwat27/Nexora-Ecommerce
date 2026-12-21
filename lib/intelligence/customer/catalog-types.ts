import { LOW_STOCK_THRESHOLD } from "@/lib/constants";

/**
 * The Customer AI's internal view of a PUBLIC catalog product. Built only by `catalog.ts` from rows that pass the storefront's
 * visibility rule. `id` is for deterministic tie-breaking inside the server and never appears in a tool output (customers and the
 * model refer to products by `slug`). Money is integer piastres. `stock` is the raw quantity and is reduced to an availability
 * label before anything leaves the server.
 */
export type CatalogVariant = Readonly<{
  sku: string;
  name: string;
  size: string | null;
  color: string | null;
  priceCents: number;
  /** A stored reference price; NEVER used as a selling price and never used in budget arithmetic. */
  compareAtCents: number | null;
  stock: number;
}>;

export type CatalogProduct = Readonly<{
  id: string;
  slug: string;
  name: string;
  brand: string;
  categoryName: string;
  categorySlug: string;
  shortDescription: string | null;
  description: string;
  createdAt: Date;
  variants: readonly CatalogVariant[];
}>;

export type Availability = "in_stock" | "low_stock" | "out_of_stock";

export function variantAvailability(stock: number): Availability {
  if (stock <= 0) return "out_of_stock";
  return stock <= LOW_STOCK_THRESHOLD ? "low_stock" : "in_stock";
}

export function isInStock(product: CatalogProduct): boolean {
  return product.variants.some((v) => v.stock > 0);
}

/** Cheapest ACTIVE variant (the storefront's "from" price). Products always have at least one variant by the visibility rule. */
export function minPriceCents(product: CatalogProduct): number {
  return product.variants.reduce((min, v) => Math.min(min, v.priceCents), Number.POSITIVE_INFINITY);
}

export function minAvailablePriceCents(product: CatalogProduct): number | null {
  const prices = product.variants.filter((v) => v.stock > 0).map((v) => v.priceCents);
  return prices.length > 0 ? Math.min(...prices) : null;
}
