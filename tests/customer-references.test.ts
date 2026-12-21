import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { extractProductReferences, MAX_REFERENCES_PER_TURN, mergeReferences } from "../lib/intelligence/customer/references";

const summary = (slug: string, extra: Record<string, unknown> = {}) => ({
  slug, name: `Name ${slug}`, url: `/product/${slug}`, brand: "B", category: { name: "C", slug: "c" }, priceFromCents: 1000, priceToCents: 2000, availability: "in_stock" as const, ...extra,
});

describe("AI-2 product references (built from tool results only)", () => {
  it("extracts from every product tool's output shape, dropping extra keys", () => {
    const search = extractProductReferences("searchProducts", { products: [summary("a", { matchedOn: ["name"], matchQuality: "exact" })] });
    assert.deepEqual(search.map((r) => r.slug), ["a"]);
    assert.ok(!("matchedOn" in search[0]), "only the reference fields survive");
    assert.deepEqual(extractProductReferences("compareProducts", { products: [summary("a"), summary("b", { colors: [] })] }).map((r) => r.slug), ["a", "b"]);
    assert.deepEqual(extractProductReferences("getProductDetails", { found: true, product: summary("d", { variants: [] }) }).map((r) => r.slug), ["d"]);
    assert.deepEqual(extractProductReferences("findSimilarProducts", { found: true, basedOn: summary("base"), similar: [{ product: summary("s1"), reasons: [] }, { product: summary("s2"), reasons: [] }] }).map((r) => r.slug), ["s1", "s2"], "the base product is not re-listed as a result");
    assert.deepEqual(extractProductReferences("findProductsWithinBudget", { products: [{ product: summary("x"), options: [] }] }).map((r) => r.slug), ["x"]);
  });

  it("tools that return no products, and unknown tool names, yield nothing", () => {
    for (const name of ["getStorePolicy", "getMyOrderStatus", "getAdminSalesSummary", "somethingElse", ""]) {
      assert.deepEqual(extractProductReferences(name, { products: [summary("a")], product: summary("a"), similar: [{ product: summary("a") }] }), [], name);
    }
  });

  it("malformed or hostile data yields nothing and never throws", () => {
    for (const data of [null, undefined, 5, "x", [], { products: "nope" }, { products: [null, 1, "x", {}] }, { products: [{ ...summary("a"), url: 5 }] }, { products: [{ slug: "only-slug" }] }]) {
      assert.deepEqual(extractProductReferences("searchProducts", data), []);
    }
    assert.deepEqual(extractProductReferences("getProductDetails", { product: { slug: "x" } }), []);
  });

  it("merging keeps first-seen order, de-duplicates by slug and caps the number of cards", () => {
    const first = [summary("a"), summary("b")];
    const merged = mergeReferences(first, [summary("b"), summary("c")]);
    assert.deepEqual(merged.map((r) => r.slug), ["a", "b", "c"]);
    const many = mergeReferences([], Array.from({ length: 30 }, (_, i) => summary(`p${i}`)));
    assert.equal(many.length, MAX_REFERENCES_PER_TURN);
    assert.deepEqual(many.map((r) => r.slug), Array.from({ length: MAX_REFERENCES_PER_TURN }, (_, i) => `p${i}`));
  });
});
