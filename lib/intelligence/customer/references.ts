import { z } from "@/lib/zod";

import { summarySchema } from "./tools";

/**
 * Product cards for the UI, built ONLY from the validated output of customer tools executed this turn. The model's text is never
 * parsed for links or product names, so the model cannot make the app render a link: every reference is a real catalog product that a
 * tool just returned, and its `url` was built by the server from the slug (`/product/{slug}`).
 */
// Non-strict projection of the tool summary shape: tool entries carry extra keys (matchedOn, colors, ...) which are dropped here.
const referenceSchema = z.object(summarySchema.shape);
export type ProductReference = z.infer<typeof referenceSchema>;
export const MAX_REFERENCES_PER_TURN = 8;

const wrapped = z.object({ product: referenceSchema }).passthrough();
const asList = z.array(z.unknown());

function collect(items: unknown, pick: (item: unknown) => unknown): ProductReference[] {
  const list = asList.safeParse(items);
  if (!list.success) return [];
  return list.data.flatMap((item) => {
    const parsed = referenceSchema.safeParse(pick(item));
    return parsed.success ? [parsed.data] : [];
  });
}

export function extractProductReferences(toolName: string, data: unknown): ProductReference[] {
  if (typeof data !== "object" || data === null) return [];
  const d = data as Record<string, unknown>;
  switch (toolName) {
    case "searchProducts":
    case "compareProducts":
      return collect(d.products, (x) => x);
    case "findProductsWithinBudget":
      return collect(d.products, (x) => (wrapped.safeParse(x).success ? (x as { product: unknown }).product : null));
    case "findSimilarProducts":
      return collect(d.similar, (x) => (wrapped.safeParse(x).success ? (x as { product: unknown }).product : null));
    case "getProductDetails": {
      const parsed = referenceSchema.safeParse(d.product);
      return parsed.success ? [parsed.data] : [];
    }
    default:
      return [];
  }
}

/** Merge into an ordered, de-duplicated (by slug) list capped per turn. */
export function mergeReferences(existing: readonly ProductReference[], incoming: readonly ProductReference[]): ProductReference[] {
  const out = [...existing];
  for (const ref of incoming) {
    if (out.length >= MAX_REFERENCES_PER_TURN) break;
    if (!out.some((r) => r.slug === ref.slug)) out.push(ref);
  }
  return out;
}
