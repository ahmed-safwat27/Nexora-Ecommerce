import type { Metadata } from "next";
import { connection } from "next/server";
import { ProductForm } from "@/components/admin/product-form";
import { prisma } from "@/lib/prisma";
import { getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";
import { requireAdminPage } from "@/lib/admin-guard";
export async function generateMetadata(): Promise<Metadata> { return { title: getTranslations(await getLocale()).newProduct }; }
export default async function NewProductPage() {
  await requireAdminPage();
  await connection();
  const t = getTranslations(await getLocale());
  const categories = await prisma.category.findMany({ where: { status: "ACTIVE" }, select: { id: true, name: true }, orderBy: { name: "asc" } });
  return <section><h2 className="text-2xl font-bold">{t.createProduct}</h2><p className="mb-6 mt-1 text-sm text-muted-foreground">{t.createProductIntro}</p>{categories.length ? <ProductForm mode="create" categories={categories} /> : <p className="rounded-xl border bg-card p-6">{t.createCategoryFirst}</p>}</section>;
}
