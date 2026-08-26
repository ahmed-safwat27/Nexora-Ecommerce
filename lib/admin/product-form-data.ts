/**
 * Pure FormData → raw-input normalization for the admin product Create/Edit
 * Server Actions. Kept out of `lib/actions/admin.actions.ts` (a `"use
 * server"` file, whose exports must all be async actions) so this logic is
 * unit-testable and shared identically between create and edit.
 *
 * Regression coverage: editing a product and changing only the name used to
 * fail with "Please correct the highlighted fields." even though nothing
 * about `compareAtPrice` changed. The browser serializes an empty optional
 * `compareAtPrice` input as `""`, but `adminProductSchema`'s optional
 * `currency` fields only treat `undefined` as "not provided" — an empty
 * string still gets run through the currency regex and fails. The fix
 * normalizes `""` to `undefined` here, at the FormData boundary, rather
 * than loosening the schema (which would let `""` slip through as a stored
 * value). See tests/admin-product-form-data.test.ts.
 */

function parseJsonArray(value: FormDataEntryValue | null): unknown[] {
  if (typeof value !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** `""` (an empty optional text input) becomes `undefined` ("not provided"); every other value, including `null`, passes through unchanged. */
export function emptyToUndefined(value: FormDataEntryValue | null): FormDataEntryValue | null | undefined {
  return typeof value === "string" && value.trim() === "" ? undefined : value;
}

/**
 * Parses the `variants` JSON blob and applies the same empty-string
 * normalization to each variant's `compareAtPrice`. Variant rows never go
 * through `FormData.get()` directly (they're serialized as one JSON hidden
 * input by the product form), so `emptyToUndefined` can't be applied at the
 * FormData layer for them the way it is for the top-level field.
 */
export function parseVariantsArray(value: FormDataEntryValue | null): unknown[] {
  return parseJsonArray(value).map((variant) => {
    if (!variant || typeof variant !== "object") return variant;
    const record = variant as Record<string, unknown>;
    if (!("compareAtPrice" in record) || record.compareAtPrice !== "") return record;
    return { ...record, compareAtPrice: undefined };
  });
}

export function productFromFormData(formData: FormData) {
  return {
    name: formData.get("name"),
    slug: formData.get("slug"),
    categoryId: formData.get("categoryId"),
    brand: formData.get("brand"),
    description: formData.get("description"),
    shortDescription: emptyToUndefined(formData.get("shortDescription")),
    images: parseJsonArray(formData.get("images")),
    price: formData.get("price"),
    compareAtPrice: emptyToUndefined(formData.get("compareAtPrice")),
    status: formData.get("status"),
    variants: parseVariantsArray(formData.get("variants")),
    isFeatured: formData.get("isFeatured") === "on",
  };
}
