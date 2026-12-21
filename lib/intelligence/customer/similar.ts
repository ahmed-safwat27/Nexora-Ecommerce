import { normalizeText } from "./search/normalize";
import { isInStock, minPriceCents, type CatalogProduct } from "./catalog-types";

/**
 * Deterministic similar-product ranking from STORED facts only: category, brand, variant color/size values, and price proximity.
 * Nothing is inferred from descriptions or images. A candidate must share the category or the brand with the base product;
 * price proximity alone never makes products "similar". Every returned reason is a fact the caller can verify in the catalog.
 *
 * Score: same category 50, same brand 20, each shared color 5 (max 2), each shared size 3 (max 2), price within 25% of the base's
 * lowest price 15 / within 50% 8 (integer arithmetic). Order: score desc, smaller price difference, newer, id.
 */
export type SimilarityReason =
  | Readonly<{ kind: "same_category"; value: string }>
  | Readonly<{ kind: "same_brand"; value: string }>
  | Readonly<{ kind: "shared_color"; value: string }>
  | Readonly<{ kind: "shared_size"; value: string }>
  | Readonly<{ kind: "price_within_25_percent" }>
  | Readonly<{ kind: "price_within_50_percent" }>;

export type SimilarHit = Readonly<{ product: CatalogProduct; score: number; reasons: readonly SimilarityReason[]; priceDifferenceCents: number }>;

function attributeValues(product: CatalogProduct, key: "color" | "size"): Map<string, string> {
  const out = new Map<string, string>();
  for (const v of product.variants) {
    const raw = v[key];
    if (!raw) continue;
    const norm = normalizeText(raw);
    if (norm && !out.has(norm)) out.set(norm, raw);
  }
  return out;
}

export function findSimilar(
  base: CatalogProduct,
  corpus: readonly CatalogProduct[],
  options: { availableOnly: boolean; onlyCheaper: boolean; limit: number },
): SimilarHit[] {
  const basePrice = minPriceCents(base);
  const baseColors = attributeValues(base, "color");
  const baseSizes = attributeValues(base, "size");
  const hits: SimilarHit[] = [];

  for (const candidate of corpus) {
    if (candidate.slug === base.slug) continue;
    if (options.availableOnly && !isInStock(candidate)) continue;
    const price = minPriceCents(candidate);
    if (options.onlyCheaper && price >= basePrice) continue;

    const reasons: SimilarityReason[] = [];
    let score = 0;
    const sameCategory = candidate.categorySlug === base.categorySlug;
    const sameBrand = normalizeText(candidate.brand) === normalizeText(base.brand);
    if (sameCategory) { reasons.push({ kind: "same_category", value: candidate.categoryName }); score += 50; }
    if (sameBrand) { reasons.push({ kind: "same_brand", value: candidate.brand }); score += 20; }
    if (!sameCategory && !sameBrand) continue;

    let colors = 0;
    for (const [norm, raw] of attributeValues(candidate, "color")) if (baseColors.has(norm) && colors < 2) { reasons.push({ kind: "shared_color", value: raw }); score += 5; colors += 1; }
    let sizes = 0;
    for (const [norm, raw] of attributeValues(candidate, "size")) if (baseSizes.has(norm) && sizes < 2) { reasons.push({ kind: "shared_size", value: raw }); score += 3; sizes += 1; }

    const diff = Math.abs(price - basePrice);
    if (diff * 100 <= basePrice * 25) { reasons.push({ kind: "price_within_25_percent" }); score += 15; }
    else if (diff * 100 <= basePrice * 50) { reasons.push({ kind: "price_within_50_percent" }); score += 8; }

    hits.push({ product: candidate, score, reasons, priceDifferenceCents: price - basePrice });
  }

  hits.sort((a, b) =>
    b.score - a.score ||
    Math.abs(a.priceDifferenceCents) - Math.abs(b.priceDifferenceCents) ||
    b.product.createdAt.getTime() - a.product.createdAt.getTime() ||
    (a.product.id < b.product.id ? -1 : a.product.id > b.product.id ? 1 : 0),
  );
  return hits.slice(0, options.limit);
}
