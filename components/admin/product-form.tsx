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
import { useT } from "@/components/shared/locale-provider";
import { formatMessage, type TranslationKey } from "@/lib/i18n";
import { enumLabel } from "@/lib/enum-labels";

const initialState: AdminActionState = {};
type VariantDraft = AdminProductInput["variants"][number];
const emptyVariant = (): VariantDraft => ({ sku: "", name: "Default", size: undefined, color: undefined, price: "0.00", compareAtPrice: undefined, stock: 0, status: "ACTIVE", isDefault: true });

export function ProductForm({ mode, id, product, categories }: { mode: "create" | "edit"; id?: string; product?: AdminProductInput; categories: { id: string; name: string }[] }) {
  const [state, formAction, pending] = useActionState(mode === "create" ? createProductAction : updateProductAction, initialState);
  const { t, lm, locale } = useT();
  const err = (message: string | undefined) => lm(message);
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
        <label className="text-sm font-medium">{t.nameLabel}<Input name="name" defaultValue={product?.name ?? ""} placeholder={t.phProductName} className="mt-2" aria-invalid={Boolean(state.fieldErrors?.name)} onChange={(event) => { if (!slugTouched) setSlug(slugify(event.target.value)); }} required />{state.fieldErrors?.name?.[0] ? <span className="mt-1 block text-xs text-destructive-text">{err(state.fieldErrors.name[0])}</span> : null}</label>
        <label className="text-sm font-medium">{t.slugLabel}<Input name="slug" value={slug} placeholder={t.phProductSlug} className="mt-2" aria-invalid={Boolean(state.fieldErrors?.slug)} onChange={(event) => { setSlugTouched(true); setSlug(event.target.value); }} required />{state.fieldErrors?.slug?.[0] ? <span className="mt-1 block text-xs text-destructive-text">{err(state.fieldErrors.slug[0])}</span> : null}</label>
        <label className="text-sm font-medium">{t.brandLabel}<Input name="brand" defaultValue={product?.brand ?? ""} placeholder={t.phBrand} className="mt-2" aria-invalid={Boolean(state.fieldErrors?.brand)} required />{state.fieldErrors?.brand?.[0] ? <span className="mt-1 block text-xs text-destructive-text">{err(state.fieldErrors.brand[0])}</span> : null}</label>
        <label className="text-sm font-medium">{t.categoryCol}<Select name="categoryId" defaultValue={product?.categoryId ?? ""} className="mt-2" aria-invalid={Boolean(state.fieldErrors?.categoryId)} required><option value="" disabled>{t.selectCategory}</option>{categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</Select>{state.fieldErrors?.categoryId?.[0] ? <span className="mt-1 block text-xs text-destructive-text">{err(state.fieldErrors.categoryId[0])}</span> : null}</label>
        <label className="text-sm font-medium">{t.statusCol}<Select name="status" defaultValue={product?.status ?? "DRAFT"} className="mt-2">{(["DRAFT","ACTIVE","ARCHIVED"] as const).map((s) => <option key={s} value={s}>{enumLabel(locale, "entityStatus", s)}</option>)}</Select></label>
        <label className="sm:col-span-2 text-sm font-medium">{t.shortDescription}<Input name="shortDescription" defaultValue={product?.shortDescription ?? ""} placeholder={t.phShortDescription} className="mt-2" maxLength={240} aria-invalid={Boolean(state.fieldErrors?.shortDescription)} />{state.fieldErrors?.shortDescription?.[0] ? <span className="mt-1 block text-xs text-destructive-text">{err(state.fieldErrors.shortDescription[0])}</span> : null}</label>
        <label className="sm:col-span-2 text-sm font-medium">{t.description}<Textarea name="description" defaultValue={product?.description ?? ""} placeholder={t.phDescription} className="mt-2 min-h-32" aria-invalid={Boolean(state.fieldErrors?.description)} required />{state.fieldErrors?.description?.[0] ? <span className="mt-1 block text-xs text-destructive-text">{err(state.fieldErrors.description[0])}</span> : null}</label>
        <div className="sm:col-span-2 space-y-3">
          <label className="text-sm font-medium">{t.productImagesLabel} <span className="font-normal text-muted-foreground">{t.productImagesHint}</span></label>
          <div className="flex flex-wrap gap-3">
            <Button type="button" variant="outline" onClick={() => fileInputRef.current?.click()} disabled={uploadingImages}><UploadIcon /> {uploadingImages ? t.uploadingEllipsis : t.uploadImages}</Button>
            <input ref={fileInputRef} type="file" accept="image/jpeg,image/png,image/webp,image/gif" multiple className="hidden" onChange={handleImageUpload} />
          </div>
          {uploadError ? <p className="text-sm text-destructive-text">{lm(uploadError)}</p> : null}
          <Textarea value={images} onChange={(event) => setImages(event.target.value)} placeholder={t.phImageUrl} className="mt-2" aria-invalid={Boolean(state.fieldErrors?.images)} required />{state.fieldErrors?.images?.[0] ? <span className="mt-1 block text-xs text-destructive-text">{err(state.fieldErrors.images[0])}</span> : null}
        </div>
        <label className="flex items-center gap-2 text-sm font-medium sm:col-span-2"><input type="checkbox" name="isFeatured" defaultChecked={product?.isFeatured} className="size-4 accent-primary" />{t.featuredProduct}</label>
      </div>

      <section aria-labelledby="variants-heading" className="space-y-4 border-t pt-6">
        <div className="flex items-center justify-between"><div><h3 id="variants-heading" className="font-semibold">{t.sellableVariants}</h3><p className="text-sm text-muted-foreground">{t.variantsHelp}</p></div><Button type="button" variant="outline" onClick={() => setVariants((current) => [...current.map((v) => ({ ...v, isDefault: false })), { ...emptyVariant(), name: `Option ${current.length + 1}` }])}><PlusIcon /> {t.addVariant}</Button></div>
        {variants.map((variant, index) => <fieldset key={index} className="grid gap-3 rounded-lg border bg-background p-4 sm:grid-cols-2 lg:grid-cols-4"><legend className="px-1 text-sm font-medium">{formatMessage(t.variantN, { n: String(index + 1) })}</legend>
          {([['name','nameLabel'],['sku','skuCol'],['size','sizeLabel'],['color','colorLabel'],['price','sortPrice'],['compareAtPrice','compareAtLabel'],['stock','stockCol']] as const satisfies ReadonlyArray<readonly [string, TranslationKey]>).map(([key,labelKey]) => <label key={key} className="text-xs font-medium text-muted-foreground">{t[labelKey]}<Input value={(variant[key] ?? "").toString()} placeholder={{ name: t.phVariantName, sku: t.phSku, size: t.phSize, color: t.phColor, price: t.phPrice, compareAtPrice: t.phCompareAt, stock: t.phStock }[key]} onChange={(event) => updateVariant(index, { [key]: key === 'stock' ? Number(event.target.value) : event.target.value } as Partial<VariantDraft>)} inputMode={key === 'price' || key === 'compareAtPrice' ? 'decimal' : key === 'stock' ? 'numeric' : undefined} className="mt-1" required={['name','sku','price','stock'].includes(key)} /></label>)}
          <label className="text-xs font-medium text-muted-foreground">{t.statusCol}<Select value={variant.status} onChange={(event) => updateVariant(index, { status: event.target.value as VariantDraft['status'] })} className="mt-1"><option value="ACTIVE">{enumLabel(locale, "entityStatus", "ACTIVE")}</option><option value="ARCHIVED">{enumLabel(locale, "entityStatus", "ARCHIVED")}</option></Select></label>
          <label className="flex items-center gap-2 text-sm"><input type="radio" name="defaultVariant" checked={variant.isDefault} onChange={() => updateVariant(index, { isDefault: true })} />{t.defaultLabel}</label>
          {variants.length > 1 ? <Button type="button" variant="ghost" className="justify-self-start text-destructive-text" onClick={() => setVariants((current) => { const next = current.filter((_, i) => i !== index); if (!next.some((v) => v.isDefault)) next[0] = { ...next[0], isDefault: true }; return next; })}><Trash2Icon /> {t.remove}</Button> : null}
        </fieldset>)}
        {state.fieldErrors?.variants?.[0] ? <p className="text-sm text-destructive-text">{err(state.fieldErrors.variants[0])}</p> : null}
      </section>
      {state.message ? <p role="status" className={`rounded-md p-3 text-sm ${state.success ? "bg-success/10 text-success-text" : "bg-destructive/10 text-destructive-text"}`}>{lm(state.message)}</p> : null}
      <Button type="submit" size="lg" disabled={pending}><SaveIcon />{pending ? t.saving : mode === "create" ? t.createProduct : t.saveProduct}</Button>
    </form>
  );
}

