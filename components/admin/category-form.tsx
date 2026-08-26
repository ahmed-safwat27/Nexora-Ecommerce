"use client";
import { useActionState, useState } from "react";
import { createCategoryAction, updateCategoryAction, type AdminActionState } from "@/lib/actions/admin.actions";
import { slugify } from "@/lib/slug";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
export function CategoryForm({ category }: { category?: { id: string; name: string; slug: string; description: string | null; status: "ACTIVE" | "ARCHIVED" } }) {
  const [state, action, pending] = useActionState(category ? updateCategoryAction : createCategoryAction, {} as AdminActionState);
  // Suggests a slug from the name until the admin edits the slug field
  // directly — after that, their input always wins.
  const [slug, setSlug] = useState(category?.slug ?? "");
  const [slugTouched, setSlugTouched] = useState(Boolean(category));
  return <form action={action} className="grid gap-4 rounded-xl border bg-card p-5 sm:grid-cols-2">{category?<input type="hidden" name="id" value={category.id}/>:null}<label className="text-sm font-medium">Name<Input name="name" className="mt-2" defaultValue={category?.name} placeholder="Example: Running Shoes" onChange={(event) => { if (!slugTouched) setSlug(slugify(event.target.value)); }} required /></label><label className="text-sm font-medium">Slug<Input name="slug" className="mt-2" value={slug} placeholder="Example: running-shoes" onChange={(event) => { setSlugTouched(true); setSlug(event.target.value); }} aria-invalid={Boolean(state.fieldErrors?.slug)} required />{state.fieldErrors?.slug?.[0] ? <span className="mt-1 block text-xs text-destructive">{state.fieldErrors.slug[0]}</span> : null}</label><label className="text-sm font-medium sm:col-span-2">Description<Textarea name="description" className="mt-2" defaultValue={category?.description??""} placeholder="Example: Shoes designed for daily training and running." /></label><label className="text-sm font-medium">Status<Select name="status" defaultValue={category?.status??"ACTIVE"} className="mt-2"><option>ACTIVE</option><option>ARCHIVED</option></Select></label><div className="flex items-end"><Button type="submit" disabled={pending}>{pending ? "Saving..." : category?"Update category":"Create category"}</Button></div>{state.message ? <p role="status" className="text-sm sm:col-span-2">{state.message}</p> : null}</form>;
}
