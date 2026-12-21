import type { Prisma } from "@/lib/generated/prisma/client";
import { sortIdsByEffectivePrice } from "@/lib/catalog-utils";

/**
 * Every product list uses a total order: the primary key first, then the
 * unique `id`, so rows with equal timestamps can never swap places between
 * requests or pages. (No `server-only` import so DB tests can use it.)
 */
export const NEWEST_ORDER = [{ createdAt: "desc" }, { id: "asc" }] satisfies Prisma.ProductOrderByWithRelationInput[];

type RankingClient = {
  product: {
    findMany: (args: {
      where: Prisma.ProductWhereInput;
      select: { id: true; createdAt: true; variants: { where: { status: "ACTIVE" }; select: { price: true; stock: true; status: true } } };
    }) => Promise<Array<{ id: string; createdAt: Date; variants: Array<{ price: { toString(): string }; stock: number; status: "ACTIVE" | "ARCHIVED" }> }>>;
  };
};

/**
 * Ids of the products matching `where`, ordered by the price the storefront
 * presents (cheapest purchasable variant) with a deterministic tie-break.
 */
export async function rankProductIdsByPrice(client: RankingClient, where: Prisma.ProductWhereInput, direction: "asc" | "desc"): Promise<string[]> {
  const rows = await client.product.findMany({
    where,
    select: { id: true, createdAt: true, variants: { where: { status: "ACTIVE" }, select: { price: true, stock: true, status: true } } },
  });
  return sortIdsByEffectivePrice(
    rows.map((row) => ({ id: row.id, createdAt: row.createdAt, variants: row.variants.map((variant) => ({ ...variant, price: variant.price.toString() })) })),
    direction,
  );
}
