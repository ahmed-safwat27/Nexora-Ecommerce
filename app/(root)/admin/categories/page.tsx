import { connection } from "next/server";
import { ArchiveIcon } from "lucide-react";
import { CategoryForm } from "@/components/admin/category-form";
import { Button } from "@/components/ui/button";
import { archiveCategoryAction } from "@/lib/actions/admin.actions";
import { prisma } from "@/lib/prisma";
export default async function AdminCategoriesPage() {
  await connection();
  const categories = await prisma.category.findMany({ include: { _count: { select: { products: true } } }, orderBy: { name: "asc" } });
  return <section className="space-y-6"><div><h2 className="text-2xl font-bold">Categories</h2><p className="text-sm text-muted-foreground">Organize discovery without orphaning products.</p></div><CategoryForm /><div className="overflow-x-auto rounded-xl border bg-card"><table className="w-full text-left text-sm"><thead className="border-b bg-muted/50"><tr><th className="p-4">Category</th><th className="p-4">Status</th><th className="p-4">Products</th><th className="p-4"></th></tr></thead><tbody className="divide-y">{categories.map((category) => <tr key={category.id}><td className="p-4"><p className="font-medium">{category.name}</p><p className="text-muted-foreground">/categories/{category.slug}</p></td><td className="p-4">{category.status}</td><td className="p-4">{category._count.products}</td><td className="p-4 text-right">{category.status === "ACTIVE" ? <form action={archiveCategoryAction}><input type="hidden" name="id" value={category.id} /><Button type="submit" variant="ghost" size="sm"><ArchiveIcon /> Archive</Button></form> : null}</td></tr>)}{categories.length === 0 ? <tr><td colSpan={4} className="p-8 text-center text-muted-foreground">No categories yet.</td></tr> : null}</tbody></table></div><div className="space-y-3"><h3 className="text-lg font-semibold">Edit categories</h3>{categories.map((category) => <details key={category.id} className="rounded-xl border"><summary className="cursor-pointer p-4 font-medium">{category.name}</summary><div className="p-4 pt-0"><CategoryForm category={category} /></div></details>)}</div></section>;
}
