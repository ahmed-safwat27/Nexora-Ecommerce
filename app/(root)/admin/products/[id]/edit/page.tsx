import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ProductForm } from "@/components/admin/product-form";
import { prisma } from "@/lib/prisma";
import { productIdSchema } from "@/lib/validators";
import { getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";
import { requireAdminPage } from "@/lib/admin-guard";
export async function generateMetadata(): Promise<Metadata> { return { title: getTranslations(await getLocale()).editProduct }; }
export default async function EditProductPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAdminPage();
  const t = getTranslations(await getLocale());
  const id = productIdSchema.safeParse((await params).id); if (!id.success) notFound();
  const [product, categories] = await Promise.all([
    prisma.product.findUnique({ where: { id: id.data }, include: { productImages: { orderBy: { position: "asc" } }, variants: { orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }] } } }),
    prisma.category.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]); if (!product) notFound();
  return <section><h2 className="text-2xl font-bold">{t.editProduct}</h2><p className="mb-6 mt-1 text-sm text-muted-foreground">{t.editProductIntro}</p><ProductForm mode="edit" id={product.id} categories={categories} product={{
    name: product.name, slug: product.slug, categoryId: product.categoryId, brand: product.brand, description: product.description,
    shortDescription: product.shortDescription ?? product.description.slice(0, 160), images: product.productImages.map((image) => image.url),
    price: product.price.toString(), compareAtPrice: product.compareAtPrice?.toString(), status: product.status, isFeatured: product.isFeatured,
    variants: product.variants.map((variant) => ({ id: variant.id, sku: variant.sku, name: variant.name, size: variant.size ?? undefined, color: variant.color ?? undefined, price: variant.price.toString(), compareAtPrice: variant.compareAtPrice?.toString(), stock: variant.stock, status: variant.status, isDefault: variant.isDefault })),
  }} /></section>;
}
