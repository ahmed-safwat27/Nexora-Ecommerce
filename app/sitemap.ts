import type { MetadataRoute } from "next";
import { connection } from "next/server";

import { SERVER_URL } from "@/lib/constants";
import { prisma } from "@/lib/prisma";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  await connection();
  const [products, categories] = await Promise.all([
    prisma.product.findMany({
      where: { status: "ACTIVE" },
      select: { slug: true, updatedAt: true, productImages: { orderBy: { position: "asc" }, select: { url: true } } },
      orderBy: { createdAt: "desc" },
    }),
    prisma.category.findMany({ where: { status: "ACTIVE" }, select: { slug: true, updatedAt: true } }),
  ]);

  return [
    {
      url: SERVER_URL,
      changeFrequency: "daily",
      priority: 1,
    },
    {
      url: `${SERVER_URL}/search`,
      changeFrequency: "daily",
      priority: 0.8,
    },
    {
      url: `${SERVER_URL}/categories`,
      changeFrequency: "weekly",
      priority: 0.8,
    },
    ...categories.map((category) => ({
      url: `${SERVER_URL}/categories/${category.slug}`,
      lastModified: category.updatedAt,
      changeFrequency: "weekly" as const,
      priority: 0.75,
    })),
    ...products.map((product) => ({
      url: `${SERVER_URL}/product/${product.slug}`,
      lastModified: product.updatedAt,
      changeFrequency: "weekly" as const,
      priority: 0.7,
      images: product.productImages.map(({ url }) => new URL(url, SERVER_URL).toString()),
    })),
  ];
}
