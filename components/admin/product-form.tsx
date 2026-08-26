"use client";

import { useActionState, useRef, useState } from "react";
import { PlusIcon, SaveIcon, Trash2Icon, UploadIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { createProductAction, updateProductAction, type AdminActionState } from "@/lib/actions/admin.actions";
import type { AdminProductInput } from "@/lib/validators";
import { getCatalogSortPrice } from "@/lib/catalog-utils";
import { slugify } from "@/lib/slug";

const initialState: AdminActionState = {};
type VariantDraft = AdminProductInput["variants"][number];
const emptyVariant = (): VariantDraft => ({ sku: "", name: "Default", size: undefined, color: undefined, price: "0.00", compareAtPrice: undefined, stock: 0, status: "ACTIVE", isDefault: true });

export function ProductForm({ mode, id, product, categories }: { mode: "create" | "edit"; id?: string; product?: AdminProductInput; categories: { id: string; name: string }[] }) {
  const [state, formAction, pending] = useActionState(mode === "create" ? createProductAction : updateProductAction, initialState);
  const [variants, setVariants] = useState<VariantDraft[]>(product?.variants ?? [emptyVariant()]);
  const [images, setImages] = useState((product?.images ?? [""]).join("\n"));
  const [uploadingImages, setUploadingImages] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Suggests a slug from the name until the admin edits the slug field
  // directly — after that, their input always wins.
  const [slug, setSlug] = useState(product?.slug ?? "");
  const [slugTouched, setSlugTouched] = useState(Boolean(product));
  const updateVariant = (index: number, patch: Partial<VariantDraft>) => setVariants((current) => current.map((variant, position) => position === index ? { ...variant, ...patch } : patch.isDefault ? { ...variant, isDefault: false } : variant));
  const sortPrice = getCatalogSortPrice(variants);
  const lowestVariant = variants.find((variant) => variant.status === "ACTIVE" && variant.price === sortPrice)
    ?? variants.find((variant) => variant.price === sortPrice);

  async function handleImageUpload(event: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    if (!files.length) return;
    setUploadingImages(true);
    setUploadError(null);

    try {
      const formData = new FormData();
      files.forEach((file) => formData.append("files", file));
      const response = await fetch("/api/admin/products/images", { method: "POST", body: formData });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload.error ?? "Image upload failed.");
      const nextUrls = Array.isArray(payload.urls) ? payload.urls.filter((value: unknown): value is string => typeof value === "string" && value.length > 0) : [];
      if (!nextUrls.length) throw new Error("No valid image URLs were returned.");
      const merged = [...new Set([...images.split("\n").map((value) => value.trim()).filter(Boolean), ...nextUrls])];
      setImages(merged.join("\n"));
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : "Image upload failed.");
    } finally {
      setUploadingImages(false);
      event.target.value = "";
    }
  }

  return (
    <form action={formAction} className="space-y-6 rounded-xl border bg-card p-5 sm:p-6">
      {id ? <input type="hidden" name="id" value={id} /> : null}
      <input type="hidden" name="images" value={JSON.stringify(images.split("\n").map((value) => value.trim()).filter(Boolean))} />
      <input type="hidden" name="variants" value={JSON.stringify(variants)} />
      <input type="hidden" name="price" value={sortPrice} />
      <input type="hidden" name="compareAtPrice" value={lowestVariant?.compareAtPrice ?? ""} />
      <div className="grid gap-5 sm:grid-cols-2">
        <label className="text-sm font-medium">Name<Input name="name" defaultValue={product?.name ?? ""} placeholder="Example: Nike Air Max 270" className="mt-2" aria-invalid={Boolean(state.fieldErrors?.name)} onChange={(event) => { if (!slugTouched) setSlug(slugify(event.target.value)); }} required />{state.fieldErrors?.name?.[0] ? <span className="mt-1 block text-xs text-destructive">{state.fieldErrors.name[0]}</span> : null}</label>
        <label className="text-sm font-medium">Slug<Input name="slug" value={slug} placeholder="Example: nike-air-max-270" className="mt-2" aria-invalid={Boolean(state.fieldErrors?.slug)} onChange={(event) => { setSlugTouched(true); setSlug(event.target.value); }} required />{state.fieldErrors?.slug?.[0] ? <span className="mt-1 block text-xs text-destructive">{state.fieldErrors.slug[0]}</span> : null}</label>
        <label className="text-sm font-medium">Brand<Input name="brand" defaultValue={product?.brand ?? ""} placeholder="Example: Nike" className="mt-2" aria-invalid={Boolean(state.fieldErrors?.brand)} required />{state.fieldErrors?.brand?.[0] ? <span className="mt-1 block text-xs text-destructive">{state.fieldErrors.brand[0]}</span> : null}</label>
        <label className="text-sm font-medium">Category<Select name="categoryId" defaultValue={product?.categoryId ?? ""} className="mt-2" aria-invalid={Boolean(state.fieldErrors?.categoryId)} required><option value="" disabled>Select category</option>{categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</Select>{state.fieldErrors?.categoryId?.[0] ? <span className="mt-1 block text-xs text-destructive">{state.fieldErrors.categoryId[0]}</span> : null}</label>
        <label className="text-sm font-medium">Status<Select name="status" defaultValue={product?.status ?? "DRAFT"} className="mt-2"><option>DRAFT</option><option>ACTIVE</option><option>ARCHIVED</option></Select></label>
        <label className="sm:col-span-2 text-sm font-medium">Short description<Input name="shortDescription" defaultValue={product?.shortDescription ?? ""} placeholder="Example: Lightweight sneakers for everyday wear" className="mt-2" maxLength={240} aria-invalid={Boolean(state.fieldErrors?.shortDescription)} />{state.fieldErrors?.shortDescription?.[0] ? <span className="mt-1 block text-xs text-destructive">{state.fieldErrors.shortDescription[0]}</span> : null}</label>
        <label className="sm:col-span-2 text-sm font-medium">Description<Textarea name="description" defaultValue={product?.description ?? ""} placeholder="Example: Describe the materials, fit, and key features." className="mt-2 min-h-32" aria-invalid={Boolean(state.fieldErrors?.description)} required />{state.fieldErrors?.description?.[0] ? <span className="mt-1 block text-xs text-destructive">{state.fieldErrors.description[0]}</span> : null}</label>
        <div className="sm:col-span-2 space-y-3">
          <label className="text-sm font-medium">Product images <span className="font-normal text-muted-foreground">(add uploads or paste one URL per line; first is primary)</span></label>
          <div className="flex flex-wrap gap-3">
            <Button type="button" variant="outline" onClick={() => fileInputRef.current?.click()} disabled={uploadingImages}><UploadIcon /> {uploadingImages ? "Uploading..." : "Upload image(s)"}</Button>
            <input ref={fileInputRef} type="file" accept="image/*" multiple className="hidden" onChange={handleImageUpload} />
          </div>
          {uploadError ? <p className="text-sm text-destructive">{uploadError}</p> : null}
          <Textarea value={images} onChange={(event) => setImages(event.target.value)} placeholder="Example: https://res.cloudinary.com/demo/image/upload/product.jpg" className="mt-2" aria-invalid={Boolean(state.fieldErrors?.images)} required />{state.fieldErrors?.images?.[0] ? <span className="mt-1 block text-xs text-destructive">{state.fieldErrors.images[0]}</span> : null}
        </div>
        <label className="flex items-center gap-2 text-sm font-medium sm:col-span-2"><input type="checkbox" name="isFeatured" defaultChecked={product?.isFeatured} className="size-4 accent-primary" />Featured product</label>
      </div>

      <section aria-labelledby="variants-heading" className="space-y-4 border-t pt-6">
        <div className="flex items-center justify-between"><div><h3 id="variants-heading" className="font-semibold">Sellable variants</h3><p className="text-sm text-muted-foreground">Use one “Default” variant for a simple product. Catalog sorting uses the lowest active variant price.</p></div><Button type="button" variant="outline" onClick={() => setVariants((current) => [...current.map((v) => ({ ...v, isDefault: false })), { ...emptyVariant(), name: `Option ${current.length + 1}` }])}><PlusIcon /> Add variant</Button></div>
        {variants.map((variant, index) => <fieldset key={index} className="grid gap-3 rounded-lg border bg-background p-4 sm:grid-cols-2 lg:grid-cols-4"><legend className="px-1 text-sm font-medium">Variant {index + 1}</legend>
          {([['name','Name'],['sku','SKU'],['size','Size'],['color','Color'],['price','Price'],['compareAtPrice','Compare-at'],['stock','Stock']] as const).map(([key,label]) => <label key={key} className="text-xs font-medium text-muted-foreground">{label}<Input value={(variant[key] ?? "").toString()} placeholder={{ name: 'Example: Default', sku: 'Example: NK-270-BLK-42', size: 'Example: 42', color: 'Example: Black', price: 'Example: 2499.00', compareAtPrice: 'Example: 2999.00', stock: 'Example: 25' }[key]} onChange={(event) => updateVariant(index, { [key]: key === 'stock' ? Number(event.target.value) : event.target.value } as Partial<VariantDraft>)} inputMode={key === 'price' || key === 'compareAtPrice' ? 'decimal' : key === 'stock' ? 'numeric' : undefined} className="mt-1" required={['name','sku','price','stock'].includes(key)} /></label>)}
          <label className="text-xs font-medium text-muted-foreground">Status<Select value={variant.status} onChange={(event) => updateVariant(index, { status: event.target.value as VariantDraft['status'] })} className="mt-1"><option>ACTIVE</option><option>ARCHIVED</option></Select></label>
          <label className="flex items-center gap-2 text-sm"><input type="radio" name="defaultVariant" checked={variant.isDefault} onChange={() => updateVariant(index, { isDefault: true })} />Default</label>
          {variants.length > 1 ? <Button type="button" variant="ghost" className="justify-self-start text-destructive" onClick={() => setVariants((current) => { const next = current.filter((_, i) => i !== index); if (!next.some((v) => v.isDefault)) next[0] = { ...next[0], isDefault: true }; return next; })}><Trash2Icon /> Remove</Button> : null}
        </fieldset>)}
        {state.fieldErrors?.variants?.[0] ? <p className="text-sm text-destructive">{state.fieldErrors.variants[0]}</p> : null}
      </section>
      {state.message ? <p role="status" className={`rounded-md p-3 text-sm ${state.success ? "bg-success/10 text-success" : "bg-destructive/10 text-destructive"}`}>{state.message}</p> : null}
      <Button type="submit" size="lg" disabled={pending}><SaveIcon />{pending ? "Saving..." : mode === "create" ? "Create product" : "Save product"}</Button>
    </form>
  );
}
