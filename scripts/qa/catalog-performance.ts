/**
 * Optional measurement of the bounded in-memory catalog search. NOT a test and not part of `npm test`.
 * Seeds synthetic products into an EMPTY, DISPOSABLE migrated database and removes them afterwards:
 *   PERF_DATABASE_URL=... node --expose-gc --import tsx scripts/qa/catalog-performance.ts
 */
import { performance } from "node:perf_hooks";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../lib/generated/prisma/client";
import { createCatalogService } from "../../lib/intelligence/customer/catalog-service";
import { createPrismaCatalogSource } from "../../lib/intelligence/services/catalog-db";

const WORDS = ["ergonomic", "travel", "ceramic", "cotton", "backpack", "mug", "tote", "hoodie", "lamp", "organizer", "black", "compact", "حقيبة", "سفر", "مريحة", "قطن"];
const word = (i: number) => WORDS[i % WORDS.length];
const text = (i: number, n: number) => Array.from({ length: n }, (_, k) => word(i * 7 + k * 3)).join(" ");

async function main() {
  const url = process.env.PERF_DATABASE_URL;
  if (!url) throw new Error("PERF_DATABASE_URL is required");
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
  try {
    if ((await prisma.product.count()) !== 0) throw new Error("Refusing to run: the database already has products");
    const categories = await Promise.all(Array.from({ length: 8 }, (_, i) => prisma.category.create({ data: { name: `Perf ${i}`, slug: `perf-${i}`, description: "perf" } })));
    const service = createCatalogService(createPrismaCatalogSource(prisma));
    const source = createPrismaCatalogSource(prisma);
    let created = 0;
    for (const size of [100, 500, 1000]) {
      for (; created < size; created += 1) {
        await prisma.product.create({
          data: {
            name: `${text(created, 4)} ${created}`, slug: `perf-${created}`, brand: `Brand ${created % 20}`, shortDescription: text(created, 14), description: text(created, 110),
            status: "ACTIVE", price: 100 + (created % 900), categoryId: categories[created % 8].id,
            productImages: { create: { url: "/x.jpg", altText: "x", position: 0 } },
            variants: { create: [0, 1, 2].map((v) => ({ sku: `PERF-${created}-${v}`, name: `V${v}`, color: word(created + v), price: 100 + (created % 900) + v, stock: (created + v) % 6, status: "ACTIVE" as const, isDefault: v === 0 })) },
          },
        });
      }
      const measure = async (run: () => Promise<unknown>) => {
        await run();
        const times: number[] = [];
        for (let i = 0; i < 15; i += 1) { const s = performance.now(); await run(); times.push(performance.now() - s); }
        times.sort((a, b) => a - b);
        return `${times[7].toFixed(0)}/${times[14].toFixed(0)}`;
      };
      const gc = (globalThis as { gc?: () => void }).gc;
      gc?.();
      const before = process.memoryUsage().heapUsed;
      const corpus = await source.loadAll();
      gc?.();
      console.log(JSON.stringify({
        products: corpus.products.length,
        corpusKB: Math.round(Buffer.byteLength(JSON.stringify(corpus.products)) / 1024),
        retainedHeapMB: gc ? +((process.memoryUsage().heapUsed - before) / 1048576).toFixed(1) : null,
        msMedianMax: {
          load: await measure(() => source.loadAll()),
          search: await measure(() => service.search({ query: "ergonomic travel backpack", inStockOnly: false, limit: 5 })),
          searchTypo: await measure(() => service.search({ query: "bakpack ceramik", inStockOnly: false, limit: 5 })),
          searchArabic: await measure(() => service.search({ query: "حقيبة سفر مريحة", inStockOnly: false, limit: 5 })),
          similar: await measure(() => service.similar("perf-1", { availableOnly: true, onlyCheaper: false, limit: 5 })),
          budget: await measure(() => service.budget({ budgetCents: 50000, includesShipping: true, limit: 5 })),
          tenConcurrentSearches: await measure(() => Promise.all(Array.from({ length: 10 }, () => service.search({ query: "mug", inStockOnly: false, limit: 5 })))),
          detailsBySlug: await measure(() => service.details("perf-1")),
        },
      }));
    }
    await prisma.product.deleteMany({ where: { slug: { startsWith: "perf-" } } });
    await prisma.category.deleteMany({ where: { slug: { startsWith: "perf-" } } });
  } finally {
    await prisma.$disconnect();
  }
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; });
