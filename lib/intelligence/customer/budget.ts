import { calculateCommerceSummary, centsToMoney, FREE_SHIPPING_THRESHOLD_CENTS, moneyToCents, STANDARD_SHIPPING_CENTS } from "@/lib/commerce/money";
import type { CatalogProduct, CatalogVariant } from "./catalog-types";

/**
 * Budget-aware discovery. All arithmetic is integer piastres. Shipping and totals come from the Commerce domain function
 * `calculateCommerceSummary` (the one checkout uses) by round-tripping the integer price through its decimal-string interface;
 * the shipping rule is NOT restated here. No coupon is passed, so no discount is ever applied or implied, and `compareAtCents`
 * is never read: only the variant's selling price counts.
 *
 * The question "does my budget include shipping?" is genuinely ambiguous in customer language, so each option reports BOTH facts:
 * `fitsItemsOnly` (price <= budget) and `fitsWithShipping` (price + shipping <= budget, for ONE unit). `includesShipping` selects
 * which one filters the list.
 *
 * Only purchasable variants (stock > 0) are offered. Ranking (explainable, total order): options whose total with shipping fits the
 * budget first, then lower price, then newer product, then id.
 */
export type BudgetOption = Readonly<{
  variant: CatalogVariant;
  shippingCents: number;
  totalCents: number;
  fitsItemsOnly: boolean;
  fitsWithShipping: boolean;
}>;

export type BudgetHit = Readonly<{ product: CatalogProduct; options: readonly BudgetOption[]; cheapest: BudgetOption }>;

export type BudgetOutcome = Readonly<{
  hits: readonly BudgetHit[];
  /** How many products fit before the display limit was applied, so "6 of 7" can be said honestly. */
  totalMatches: number;
  /** In-budget products that currently have no purchasable variant (reported as a count so "none available" is explainable). */
  outOfStockWithinBudget: number;
  shippingRule: Readonly<{ standardShippingCents: number; freeShippingThresholdCents: number }>;
}>;

export function unitPurchase(priceCents: number): { shippingCents: number; totalCents: number } {
  const summary = calculateCommerceSummary([{ unitPrice: centsToMoney(priceCents), quantity: 1 }]);
  return { shippingCents: moneyToCents(summary.shippingPrice), totalCents: moneyToCents(summary.totalPrice) };
}

export function discoverWithinBudget(
  corpus: readonly CatalogProduct[],
  args: { budgetCents: number; includesShipping: boolean; limit: number },
): BudgetOutcome {
  const hits: BudgetHit[] = [];
  let outOfStockWithinBudget = 0;

  for (const product of corpus) {
    const options: BudgetOption[] = [];
    let anyInBudgetButSoldOut = false;
    for (const variant of product.variants) {
      const { shippingCents, totalCents } = unitPurchase(variant.priceCents);
      const fitsItemsOnly = variant.priceCents <= args.budgetCents;
      const fitsWithShipping = totalCents <= args.budgetCents;
      if (!(args.includesShipping ? fitsWithShipping : fitsItemsOnly)) continue;
      if (variant.stock <= 0) { anyInBudgetButSoldOut = true; continue; }
      options.push({ variant, shippingCents, totalCents, fitsItemsOnly, fitsWithShipping });
    }
    if (options.length === 0) {
      if (anyInBudgetButSoldOut) outOfStockWithinBudget += 1;
      continue;
    }
    options.sort((a, b) => a.variant.priceCents - b.variant.priceCents || (a.variant.sku < b.variant.sku ? -1 : 1));
    hits.push({ product, options, cheapest: options[0] });
  }

  hits.sort((a, b) =>
    Number(b.cheapest.fitsWithShipping) - Number(a.cheapest.fitsWithShipping) ||
    a.cheapest.variant.priceCents - b.cheapest.variant.priceCents ||
    b.product.createdAt.getTime() - a.product.createdAt.getTime() ||
    (a.product.id < b.product.id ? -1 : a.product.id > b.product.id ? 1 : 0),
  );

  return {
    hits: hits.slice(0, args.limit),
    totalMatches: hits.length,
    outOfStockWithinBudget,
    shippingRule: { standardShippingCents: STANDARD_SHIPPING_CENTS, freeShippingThresholdCents: FREE_SHIPPING_THRESHOLD_CENTS },
  };
}
