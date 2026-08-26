import type { Metadata } from "next";
import { connection } from "next/server";
import { ProductForm } from "@/components/admin/product-form";
import { prisma } from "@/lib/prisma";
export const metadata: Metadata = { title: "New product" };
export default async function NewProductPage() {
  await connection();
  const categories = await prisma.category.findMany({ where: { status: "ACTIVE" }, select: { id: true, name: true }, orderBy: { name: "asc" } });
  return <section><h2 className="text-2xl font-bold">Create product</h2><p className="mb-6 mt-1 text-sm text-muted-foreground">Add a product and its exact sellable variants.</p>{categories.length ? <ProductForm mode="create" categories={categories} /> : <p className="rounded-xl border bg-card p-6">Create an active category before adding products.</p>}</section>;
}
