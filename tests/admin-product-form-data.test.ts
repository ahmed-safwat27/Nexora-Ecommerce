import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { adminProductSchema } from "../lib/validators";
import { emptyToUndefined, parseVariantsArray, productFromFormData } from "../lib/admin/product-form-data";

function baseFormData(overrides: Record<string, string> = {}) {
  const formData = new FormData();
  const fields: Record<string, string> = {
    name: "Test Shoe",
    slug: "test-shoe",
    categoryId: "11111111-1111-4111-8111-111111111111",
    brand: "Nexora",
    description: "A sufficiently detailed product description.",
    shortDescription: "A concise product description.",
    images: JSON.stringify(["/images/products/test-shoe.jpg"]),
    price: "49.99",
    compareAtPrice: "",
    status: "ACTIVE",
    variants: JSON.stringify([
      { sku: "SKU-1", name: "Default", price: "49.99", compareAtPrice: "", stock: 5, status: "ACTIVE", isDefault: true },
    ]),
    ...overrides,
  };
  for (const [key, value] of Object.entries(fields)) formData.set(key, value);
  return formData;
}

describe("admin product FormData normalization", () => {
  it("treats an empty optional compareAtPrice as not provided", () => {
    assert.equal(emptyToUndefined(""), undefined);
    assert.equal(emptyToUndefined("  "), undefined);
    assert.equal(emptyToUndefined("19.99"), "19.99");
    assert.equal(emptyToUndefined(null), null);
  });

  it("normalizes an empty variant compareAtPrice inside the variants JSON blob", () => {
    const variants = parseVariantsArray(JSON.stringify([
      { sku: "A", compareAtPrice: "" },
      { sku: "B", compareAtPrice: "10.00" },
      { sku: "C" },
    ])) as Record<string, unknown>[];
    assert.equal(variants[0].compareAtPrice, undefined);
    assert.equal(variants[1].compareAtPrice, "10.00");
    assert.equal("compareAtPrice" in variants[2], false);
  });

  it("regression: Product Edit with an unset compareAtPrice and an unchanged name-only edit validates successfully", () => {
    // Reproduces the confirmed production bug: editing a product and
    // changing only the name produced "Please correct the highlighted
    // fields." because compareAtPrice arrived as "" from the hidden input
    // and failed the currency schema before this fix.
    const parsed = adminProductSchema.safeParse(productFromFormData(baseFormData({ name: "Renamed Shoe" })));
    assert.equal(parsed.success, true);
    if (parsed.success) {
      assert.equal(parsed.data.compareAtPrice, undefined);
      assert.equal(parsed.data.variants[0].compareAtPrice, undefined);
    }
  });

  it("still validates a populated compareAtPrice, including the 'must exceed price' rule", () => {
    const valid = adminProductSchema.safeParse(productFromFormData(baseFormData({ compareAtPrice: "59.99" })));
    assert.equal(valid.success, true);

    const tooLow = adminProductSchema.safeParse(productFromFormData(baseFormData({ compareAtPrice: "10.00" })));
    assert.equal(tooLow.success, false);
  });

  it("accepts empty optional fields in the admin product form payload", () => {
    const parsed = adminProductSchema.safeParse(productFromFormData(baseFormData({
      shortDescription: "",
      compareAtPrice: "",
      images: JSON.stringify(["https://cdn.example.com/1.jpg", "https://cdn.example.com/2.jpg"]),
    })));

    assert.equal(parsed.success, true);
    if (parsed.success) {
      assert.equal(parsed.data.shortDescription, undefined);
      assert.equal(parsed.data.compareAtPrice, undefined);
      assert.equal(parsed.data.images.length, 2);
    }
  });

  it("still rejects a malformed (non-empty, non-numeric) compareAtPrice", () => {
    const parsed = adminProductSchema.safeParse(productFromFormData(baseFormData({ compareAtPrice: "not-a-price" })));
    assert.equal(parsed.success, false);
  });
});
