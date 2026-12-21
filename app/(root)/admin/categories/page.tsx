import { connection } from "next/server";
import { ArchiveIcon } from "lucide-react";
import { CategoryForm } from "@/components/admin/category-form";
import { Button } from "@/components/ui/button";
import { archiveCategoryAction } from "@/lib/actions/admin.actions";
import { prisma } from "@/lib/prisma";
import { getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";
import { enumLabel } from "@/lib/enum-labels";
import { formatNumber } from "@/lib/format";
import { requireAdminPage } from "@/lib/admin-guard";
export default async function AdminCategoriesPage() {
  await requireAdminPage();
  await connection();
  const locale = await getLocale();
  const t = getTranslations(locale);
  const categories = await prisma.category.findMany({ include: { _count: { select: { products: true } } }, orderBy: { name: "asc" } });
  return <section className="space-y-6"><div><h2 className="text-2xl font-bold">{t.categories}</h2><p className="text-sm text-muted-foreground">{t.adminCategoriesIntro}</p></div><CategoryForm /><div className="overflow-x-auto rounded-xl border bg-card" tabIndex={0}><table className="w-full text-start text-sm"><thead className="border-b bg-muted/50"><tr><th className="p-4">{t.categoryCol}</th><th className="p-4">{t.statusCol}</th><th className="p-4">{t.adminNavProducts}</th><th className="p-4"></th></tr></thead><tbody className="divide-y">{categories.map((category) => <tr key={category.id}><td className="p-4"><p className="font-medium">{category.name}</p><p className="text-muted-foreground">/categories/{category.slug}</p></td><td className="p-4">{enumLabel(locale, "entityStatus", category.status)}</td><td className="p-4">{formatNumber(locale, category._count.products)}</td><td className="p-4 text-end">{category.status === "ACTIVE" ? <form action={archiveCategoryAction}><input type="hidden" name="id" value={category.id} /><Button type="submit" variant="ghost" size="sm"><ArchiveIcon /> {t.archive}</Button></form> : null}</td></tr>)}{categories.length === 0 ? <tr><td colSpan={4} className="p-8 text-center text-muted-foreground">{t.noCategoriesYet}</td></tr> : null}</tbody></table></div><div className="space-y-3"><h3 className="text-lg font-semibold">{t.editCategories}</h3>{categories.map((category) => <details key={category.id} className="rounded-xl border"><summary className="cursor-pointer p-4 font-medium">{category.name}</summary><div className="p-4 pt-0"><CategoryForm category={category} /></div></details>)}</div></section>;
}
