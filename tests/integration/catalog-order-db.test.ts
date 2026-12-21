import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { it } from "node:test";

const databaseUrl = process.env.TEST_DATABASE_URL;

it("orders catalog pages deterministically with equal timestamps, equal prices and mixed stock", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, async () => {
  const [{ Pool }, { PrismaPg }, { PrismaClient }, { NEWEST_ORDER, rankProductIdsByPrice }, { CATALOG_PAGE_SIZE }] = await Promise.all([
    import("pg"), import("@prisma/adapter-pg"), import("../../lib/generated/prisma/client"), import("../../lib/catalog-query"), import("../../lib/catalog-utils"),
  ]);
  const pool = new Pool({ connectionString: databaseUrl, max: 4 });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  const suffix = randomUUID().slice(0, 8);
  let categoryId = "";
  try {
    const category = await prisma.category.create({ data: { name: `Order ${suffix}`, slug: `order-${suffix}`, status: "ACTIVE" } });
    categoryId = category.id;
    const sameTime = new Date("2026-01-01T00:00:00.000Z");
    const total = 30; // > 2 pages of 12
    for (let i = 0; i < total; i += 1) {
      const product = await prisma.product.create({
        data: { name: `P${i}-${suffix}`, slug: `p${i}-${suffix}`, description: "Ordering test product", shortDescription: "x", brand: "T", price: "10.00", status: "ACTIVE", categoryId, createdAt: sameTime },
      });
      await prisma.productImage.create({ data: { productId: product.id, url: "/x.jpg", position: 0 } });
      // every product shares the price 10.00; every 3rd has a cheaper SOLD-OUT variant, every 5th is sold out entirely
      const allSoldOut = i % 5 === 0;
      await prisma.productVariant.create({ data: { productId: product.id, sku: `S${i}-${suffix}`, name: "A", price: "10.00", stock: allSoldOut ? 0 : 3, status: "ACTIVE", isDefault: true } });
      if (i % 3 === 0) await prisma.productVariant.create({ data: { productId: product.id, sku: `T${i}-${suffix}`, name: "B", price: "1.00", stock: 0, status: "ACTIVE", isDefault: false } });
    }
    const where = { category: { slug: category.slug } };
    const pageIds = async (page: number) => (await prisma.product.findMany({ where, orderBy: NEWEST_ORDER, skip: (page - 1) * CATALOG_PAGE_SIZE, take: CATALOG_PAGE_SIZE, select: { id: true } })).map((row) => row.id);

    const pages = [await pageIds(1), await pageIds(2), await pageIds(3)];
    const all = pages.flat();
    assert.equal(all.length, total);
    assert.equal(new Set(all).size, total, "newest sort: no repeats or gaps across pages despite identical createdAt");
    for (let run = 0; run < 3; run += 1) assert.deepEqual([await pageIds(1), await pageIds(2), await pageIds(3)], pages, "stable across repeated requests");

    const asc = await rankProductIdsByPrice(prisma, where, "asc");
    const desc = await rankProductIdsByPrice(prisma, where, "desc");
    assert.equal(asc.length, total);
    assert.equal(new Set(asc).size, total);
    assert.deepEqual(await rankProductIdsByPrice(prisma, where, "asc"), asc, "price sort is stable across requests");
    assert.deepEqual(asc.slice().sort(), desc.slice().sort());

    // The presented price is the cheapest *purchasable* variant: a sold-out 1.00 variant
    // must not drag an available product down; a fully sold-out product falls back to its
    // lowest active price (1.00 when it has the cheap sibling, otherwise 10.00).
    const rows = await prisma.product.findMany({ where, select: { id: true, slug: true } });
    const slugOf = new Map(rows.map((row) => [row.id, row.slug]));
    const index = (id: string) => Number(slugOf.get(id)!.match(/^p(\d+)-/)![1]);
    const presented = (id: string) => { const n = index(id); return n % 5 === 0 && n % 3 === 0 ? 1 : 10; };
    const ascPrices = asc.map(presented);
    const descPrices = desc.map(presented);
    assert.deepEqual(ascPrices, ascPrices.slice().sort((a, b) => a - b), "price-low is non-decreasing by presented price");
    assert.deepEqual(descPrices, descPrices.slice().sort((a, b) => b - a), "price-high is non-increasing by presented price");
    assert.equal(ascPrices.filter((price) => price === 1).length, 2); // products 0 and 15 only
    assert.ok(asc.slice(0, 2).every((id) => [0, 15].includes(index(id))), "only fully sold-out products fall back to the sold-out 1.00 price");
  } finally {
    if (categoryId) {
      await prisma.productVariant.deleteMany({ where: { product: { categoryId } } });
      await prisma.productImage.deleteMany({ where: { product: { categoryId } } });
      await prisma.product.deleteMany({ where: { categoryId } });
      await prisma.category.delete({ where: { id: categoryId } }).catch(() => {});
    }
    await prisma.$disconnect();
    await pool.end();
  }
});
