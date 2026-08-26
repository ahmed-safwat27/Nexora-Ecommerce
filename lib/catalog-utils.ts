import { z } from "zod";

export const CATALOG_SORTS = ["newest", "price-low", "price-high", "rating"] as const;
export type CatalogSort = (typeof CATALOG_SORTS)[number];

export const catalogQuerySchema = z.object({
  q: z.string().trim().max(100).catch(""),
  category: z.string().trim().max(100).catch(""),
  sort: z.enum(CATALOG_SORTS).catch("newest"),
  page: z.coerce.number().int().positive().catch(1),
});

export type CatalogQuery = z.infer<typeof catalogQuerySchema>;

export function parseCatalogQuery(input: Record<string, string | string[] | undefined>): CatalogQuery {
  const first = (value: string | string[] | undefined) =>
    Array.isArray(value) ? value[0] : value;

  return catalogQuerySchema.parse({
    q: first(input.q),
    category: first(input.category),
    sort: first(input.sort),
    page: first(input.page),
  });
}

export function catalogUrl(query: CatalogQuery, page = query.page): string {
  const params = new URLSearchParams();
  if (query.q) params.set("q", query.q);
  if (query.category) params.set("category", query.category);
  if (query.sort !== "newest") params.set("sort", query.sort);
  if (page > 1) params.set("page", String(page));
  const suffix = params.toString();
  return suffix ? `/search?${suffix}` : "/search";
}

export function getCatalogSortPrice(
  variants: ReadonlyArray<{ price: string; status: "ACTIVE" | "ARCHIVED" }>,
): string {
  const active = variants.filter((variant) => variant.status === "ACTIVE");
  const candidates = active.length ? active : variants;
  if (!candidates.length) throw new Error("At least one variant is required");
  return candidates.reduce(
    (lowest, variant) => Number(variant.price) < Number(lowest) ? variant.price : lowest,
    candidates[0].price,
  );
}
