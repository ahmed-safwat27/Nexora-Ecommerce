import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ProductForm } from "@/components/admin/product-form";
import { prisma } from "@/lib/prisma";
import { productIdSchema } from "@/lib/validators";
export const metadata: Metadata = { title: "Edit product" };
export default async function EditProductPage({ params }: { params: Promise<{ id: string }> }) {
  const id = productIdSchema.safeParse((await params).id); if (!id.success) notFound();
  const [product, categories] = await Promise.all([
    prisma.product.findUnique({ where: { id: id.data }, include: { productImages: { orderBy: { position: "asc" } }, variants: { orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }] } } }),
    prisma.category.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]); if (!product) notFound();
  return <section><h2 className="text-2xl font-bold">Edit product</h2><p className="mb-6 mt-1 text-sm text-muted-foreground">Update catalog content, variants, pricing, and inventory.</p><ProductForm mode="edit" id={product.id} categories={categories} product={{
    name: product.name, slug: product.slug, categoryId: product.categoryId, brand: product.brand, description: product.description,
    shortDescription: product.shortDescription ?? product.description.slice(0, 160), images: product.productImages.map((image) => image.url),
    price: product.price.toString(), compareAtPrice: product.compareAtPrice?.toString(), status: product.status, isFeatured: product.isFeatured,
    variants: product.variants.map((variant) => ({ id: variant.id, sku: variant.sku, name: variant.name, size: variant.size ?? undefined, color: variant.color ?? undefined, price: variant.price.toString(), compareAtPrice: variant.compareAtPrice?.toString(), stock: variant.stock, status: variant.status, isDefault: variant.isDefault })),
  }} /></section>;
}
