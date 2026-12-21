import type { Prisma, PrismaClient } from "@/lib/generated/prisma/client";
import { moneyToCents } from "@/lib/commerce/money";
import type { CatalogProduct } from "../customer/catalog-types";
import type { CatalogCorpus, CatalogSource } from "../customer/catalog-service";

/**
 * The Customer AI's READ-ONLY view of the public catalog.
 *
 * VISIBILITY. `PUBLIC_PRODUCT_WHERE` is the storefront's own rule (`publicWhere` in lib/actions/product.actions.ts): an ACTIVE product in an
 * ACTIVE category with at least one image and at least one ACTIVE variant; only ACTIVE variants are read. It is restated here (rather than
 * imported) because that module is `server-only`, request-scoped (`connection()`) and Commerce-adjacent, so Track B must not modify or
 * load it. tests/customer-catalog-db.test.ts pins this object to the storefront's source text so the two cannot drift silently.
 * A DRAFT/ARCHIVED product, one in an inactive category, one without images or without an active variant is absent here, and a lookup
 * for it returns exactly what an unknown slug returns.
 *
 * PRICES. Only variant selling prices are used (the storefront ignores `Product.price`, which defaults to 0.00). Decimal -> integer
 * piastres via the Commerce `moneyToCents` on a fixed 2-decimal string: no floating point.
 *
 * NEVER READ: cost, supplier, margin or inventory-transaction data (none exists in the product tables, and none is selected), `rating`,
 * `numReviews`, banners, admin fields.
 */
export type CatalogDb = Pick<PrismaClient, "product">;

export const PUBLIC_PRODUCT_WHERE = {
  status: "ACTIVE" as const,
  category: { status: "ACTIVE" as const },
  productImages: { some: {} },
  variants: { some: { status: "ACTIVE" as const } },
} satisfies Prisma.ProductWhereInput;

/** Upper bound on products loaded per request; beyond it the result is flagged `truncated` rather than silently incomplete. */
export const MAX_CATALOG_PRODUCTS = 1000;

const SELECT = {
  id: true,
  slug: true,
  name: true,
  brand: true,
  shortDescription: true,
  description: true,
  createdAt: true,
  category: { select: { name: true, slug: true } },
  variants: {
    where: { status: "ACTIVE" as const },
    orderBy: [{ isDefault: "desc" as const }, { createdAt: "asc" as const }],
    select: { sku: true, name: true, size: true, color: true, price: true, compareAtPrice: true, stock: true },
  },
} satisfies Prisma.ProductSelect;

type Row = Prisma.ProductGetPayload<{ select: typeof SELECT }>;

function toCatalogProduct(row: Row): CatalogProduct {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    brand: row.brand,
    categoryName: row.category.name,
    categorySlug: row.category.slug,
    shortDescription: row.shortDescription,
    description: row.description,
    createdAt: row.createdAt,
    variants: row.variants.map((v) => ({
      sku: v.sku,
      name: v.name,
      size: v.size,
      color: v.color,
      priceCents: moneyToCents(v.price.toFixed(2)),
      compareAtCents: v.compareAtPrice ? moneyToCents(v.compareAtPrice.toFixed(2)) : null,
      stock: v.stock,
    })),
  };
}

export function createPrismaCatalogSource(db: CatalogDb): CatalogSource {
  return {
    async loadAll(): Promise<CatalogCorpus> {
      const rows = await db.product.findMany({
        where: PUBLIC_PRODUCT_WHERE,
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        take: MAX_CATALOG_PRODUCTS + 1,
        select: SELECT,
      });
      return { products: rows.slice(0, MAX_CATALOG_PRODUCTS).map(toCatalogProduct), truncated: rows.length > MAX_CATALOG_PRODUCTS };
    },
    async loadBySlugs(slugs) {
      if (slugs.length === 0) return [];
      const rows = await db.product.findMany({ where: { ...PUBLIC_PRODUCT_WHERE, slug: { in: [...slugs] } }, select: SELECT, take: 20 });
      return rows.map(toCatalogProduct);
    },
  };
}
