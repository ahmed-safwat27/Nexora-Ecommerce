import { z } from "@/lib/zod";

import { slugSchema } from "@/lib/validators";
import type { PrismaClient } from "@/lib/generated/prisma/client";
import { PUBLIC_PRODUCT_WHERE } from "./catalog-db";

/**
 * Current-page context, resolved on the SERVER.
 *
 * The client may send only `{ type, slug }` (strictly validated). Nothing else from the page is accepted: no title, price, stock,
 * description or text. The server checks that the slug resolves to something the storefront itself would show (the same visibility
 * rule as the public catalog); otherwise the context is dropped and the turn proceeds as if no page were attached, which is also
 * the response for a hidden product, so context can never be used to probe or bypass visibility.
 *
 * The result is just the verified identifier. The model learns product facts only by calling the catalog tools, which re-read the
 * database; the page context never carries catalog text into the prompt.
 */
export const pageContextInputSchema = z.strictObject({ type: z.enum(["product", "category"]), slug: slugSchema.max(120) });
export type PageContextInput = z.infer<typeof pageContextInputSchema>;
export type ResolvedPageContext = Readonly<{ type: "product" | "category"; slug: string }>;

export type PageContextDb = Pick<PrismaClient, "product" | "category">;

export async function resolvePageContext(db: PageContextDb, raw: unknown): Promise<ResolvedPageContext | null> {
  const parsed = pageContextInputSchema.safeParse(raw);
  if (!parsed.success) return null;
  const { type, slug } = parsed.data;
  if (type === "product") {
    const found = await db.product.findFirst({ where: { ...PUBLIC_PRODUCT_WHERE, slug }, select: { slug: true } });
    return found ? { type, slug: found.slug } : null;
  }
  const category = await db.category.findFirst({ where: { slug, status: "ACTIVE" }, select: { slug: true } });
  return category ? { type, slug: category.slug } : null;
}
