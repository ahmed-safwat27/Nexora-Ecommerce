import "server-only";

import { prisma } from "@/lib/prisma";
import { createCatalogService } from "./customer/catalog-service";
import { createPrismaCatalogSource } from "./services/catalog-db";
import { pageContextInputSchema, resolvePageContext, type ResolvedPageContext } from "./services/page-context";

/**
 * Server-side resolution of the `?product=` / `?category=` query parameters of the assistant pages. The query string is untrusted: it is
 * validated, checked against the public catalog (the same visibility rule as everywhere else) and reduced to a verified identifier plus
 * a display label that comes from the DATABASE (never from the URL). A hidden or unknown value yields null and the page behaves as if
 * no page were attached. The label is rendered as escaped React text.
 */
export type UiPageContext = Readonly<ResolvedPageContext & { label: string }>;

export async function resolveUiContext(search: { product?: string | string[]; category?: string | string[] }): Promise<UiPageContext | null> {
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const product = first(search.product);
  const category = first(search.category);
  const raw = product ? { type: "product" as const, slug: product } : category ? { type: "category" as const, slug: category } : null;
  if (!raw || !pageContextInputSchema.safeParse(raw).success) return null;
  const resolved = await resolvePageContext(prisma, raw);
  if (!resolved) return null;
  if (resolved.type === "product") {
    const details = await createCatalogService(createPrismaCatalogSource(prisma)).details(resolved.slug);
    return details ? { ...resolved, label: details.name.slice(0, 120) } : null;
  }
  const row = await prisma.category.findFirst({ where: { slug: resolved.slug, status: "ACTIVE" }, select: { name: true } });
  return row ? { ...resolved, label: row.name.slice(0, 120) } : null;
}
