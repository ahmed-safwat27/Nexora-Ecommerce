"use client";
import { useT } from "@/components/shared/locale-provider";
import { enumLabel } from "@/lib/enum-labels";
import { useActionState, useState } from "react";
import { createCategoryAction, updateCategoryAction, type AdminActionState } from "@/lib/actions/admin.actions";
import { slugify } from "@/lib/slug";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
export function CategoryForm({ category }: { category?: { id: string; name: string; slug: string; description: string | null; status: "ACTIVE" | "ARCHIVED" } }) {
  const [state, action, pending] = useActionState(category ? updateCategoryAction : createCategoryAction, {} as AdminActionState);
  const { t, lm, locale } = useT();
  // Suggests a slug from the name until the admin edits the slug field
  // directly — after that, their input always wins.
  const [slug, setSlug] = useState(category?.slug ?? "");
  const [slugTouched, setSlugTouched] = useState(Boolean(category));
  return <form action={action} className="grid gap-4 rounded-xl border bg-card p-5 sm:grid-cols-2">{category?<input type="hidden" name="id" value={category.id}/>:null}<label className="text-sm font-medium">{t.nameLabel}<Input name="name" className="mt-2" defaultValue={category?.name} placeholder={t.categoryNamePlaceholder} onChange={(event) => { if (!slugTouched) setSlug(slugify(event.target.value)); }} required /></label><label className="text-sm font-medium">{t.slugLabel}<Input name="slug" className="mt-2" value={slug} placeholder={t.categorySlugPlaceholder} onChange={(event) => { setSlugTouched(true); setSlug(event.target.value); }} aria-invalid={Boolean(state.fieldErrors?.slug)} required />{state.fieldErrors?.slug?.[0] ? <span className="mt-1 block text-xs text-destructive-text">{lm(state.fieldErrors.slug[0])}</span> : null}</label><label className="text-sm font-medium sm:col-span-2">{t.description}<Textarea name="description" className="mt-2" defaultValue={category?.description??""} placeholder={t.categoryDescriptionPlaceholder} /></label><label className="text-sm font-medium">{t.statusCol}<Select name="status" defaultValue={category?.status??"ACTIVE"} className="mt-2"><option value="ACTIVE">{enumLabel(locale, "entityStatus", "ACTIVE")}</option><option value="ARCHIVED">{enumLabel(locale, "entityStatus", "ARCHIVED")}</option></Select></label><div className="flex items-end"><Button type="submit" disabled={pending}>{pending ? t.saving : category ? t.updateCategory : t.createCategory}</Button></div>{state.message ? <p role="status" className="text-sm sm:col-span-2">{lm(state.message)}</p> : null}</form>;
}
