import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it } from "node:test";

import ProductCard from "../components/shared/product/product-card";
import ProductPrice from "../components/shared/product/product-price";
import ProductImages from "../components/shared/product/product-images";
import { LOW_STOCK_THRESHOLD } from "../lib/constants";
import { getGalleryTarget } from "../lib/gallery-keys";
import { getAvailability, getLeadDescription, getSaleInfo } from "../lib/product-presentation";
import { clampQuantity, getVariantDetailLine } from "../lib/variant-presentation";
import { parseProduct, type Product } from "../lib/validators";
import { getTranslations, type Locale } from "../lib/i18n";

const variant = (over: Record<string, unknown> = {}) => ({
  id: "11111111-1111-4111-8111-111111111111", sku: "SKU-1", name: "Default", size: null, color: null, price: "100.00", compareAtPrice: null, stock: 10, status: "ACTIVE", isDefault: true, ...over,
});
const product = (over: Record<string, unknown> = {}, variants = [variant()]): Product => parseProduct({
  id: "22222222-2222-4222-8222-222222222222", name: "Test Tee", slug: "test-tee", category: "Clothing", categorySlug: "clothing", images: ["/images/products/nike-air-max-270.jpg"],
  brand: "Nexora", description: "Long description", shortDescription: "Short", status: "ACTIVE", stock: variants.reduce((s, v) => s + (v.stock as number), 0),
  price: "100.00", rating: "0", numReviews: 0, isFeatured: false, banner: null, createdAt: new Date("2020-01-01"), variants, ...over,
});
const card = (p: Product, locale: Locale = "en") => renderToStaticMarkup(createElement(ProductCard, { product: p, locale }));
const links = (html: string) => Array.from(html.matchAll(/<a [^>]*href="([^"]*)"/g), (m) => m[1]);

describe("product card structure", () => {
  it("has exactly one link to the product and no nested interactive elements", () => {
    const html = card(product());
    assert.equal(links(html).filter((href) => href === "/product/test-tee").length, 1);
    assert.equal(links(html).length, 2); // product + category
    assert.equal(/<a [^>]*>[^]*?<button/.test(html), false);
    assert.equal(html.includes("<button"), false);
  });
  it("does not duplicate the product name in an sr-only 'View product' label", () => {
    const html = card(product());
    assert.equal(html.includes("View product"), false);
    assert.equal((html.match(/>Test Tee</g) ?? []).length, 1);
  });
  it("uses a decorative image beside the named link and keeps it contained, not cropped", () => {
    const html = card(product());
    assert.match(html, /alt=""/);
    assert.ok(html.includes("object-contain"));
    assert.equal(html.includes("object-cover"), false);
    assert.ok(html.includes("p-3"));
  });
  it("keeps the category link above the stretched area", () => {
    assert.match(card(product()), /<a [^>]*class="[^"]*z-10[^"]*"[^>]*href="\/categories\/clothing"/);
  });
  it("marks merchant text dir=auto", () => {
    const html = card(product({ name: "قميص قطني" }));
    assert.match(html, /<h3[^>]*dir="auto"/);
  });
  it("keeps stock labels", () => {
    assert.ok(card(product({}, [variant({ stock: 0 })])).includes("Out of stock"));
    assert.ok(card(product({}, [variant({ stock: 3 })])).includes("Low stock"));
  });
});

describe("sale presentation", () => {
  it("shows a badge, the old price and the real price only for a valid compare-at price", () => {
    const html = card(product({}, [variant({ price: "80.00", compareAtPrice: "100.00" })]));
    assert.ok(html.includes("20% off"));
    assert.match(html, /<del[^>]*><span class="sr-only">Previously <\/span>[^<]*100/);
    assert.ok(html.includes("80"));
  });
  it("localises the badge", () => {
    const html = card(product({}, [variant({ price: "80.00", compareAtPrice: "100.00" })]), "ar");
    assert.ok(html.includes("خصم"));
  });
  it("does not invent a sale when there is no compare-at price or it is not greater", () => {
    for (const compareAtPrice of [null, "100.00", "90.00"]) {
      const html = card(product({}, [variant({ price: "100.00", compareAtPrice })]));
      assert.equal(html.includes("% off"), false, String(compareAtPrice));
      assert.equal(html.includes("<del"), false);
      assert.equal(html.includes(">Sale<"), false);
    }
  });
  it("getSaleInfo rounds down and hides sub-1% discounts", () => {
    assert.deepEqual(getSaleInfo("1890.00", "2200.00"), { percentOff: 14 });
    assert.deepEqual(getSaleInfo("99.90", "100.00"), { percentOff: null });
    assert.equal(getSaleInfo("100.00", "100.00"), null);
    assert.equal(getSaleInfo("100.00", null), null);
    assert.equal(getSaleInfo("abc", "100"), null);
  });
  it("ProductPrice exposes the previous price to screen readers without aria-label on a span", () => {
    const html = renderToStaticMarkup(createElement(ProductPrice, { value: "80", compareAt: "100" }));
    assert.ok(html.includes("<del"));
    assert.equal(html.includes("aria-label"), false);
  });
});

describe("low-stock threshold", () => {
  it("is centralised with the unchanged value and used everywhere", () => {
    assert.equal(LOW_STOCK_THRESHOLD, 5);
    assert.equal(getAvailability(5).tone, "warning");
    assert.equal(getAvailability(6).tone, "available");
    assert.equal(getAvailability(0).tone, "unavailable");
    for (const file of ["lib/product-presentation.ts", "components/shared/product/add-to-cart.tsx"]) {
      const source = readFileSync(file, "utf8");
      assert.ok(source.includes("LOW_STOCK_THRESHOLD"), file);
      assert.equal(/<=\s*5\b/.test(source), false, `${file} still hardcodes 5`);
    }
  });
});

describe("product details page", () => {
  const page = readFileSync("app/(root)/product/[slug]/page.tsx", "utf8");
  it("no longer renders its own price or availability next to AddToCart's live panel", () => {
    assert.equal(page.includes("ProductPrice"), false);
    assert.equal(page.includes("AvailabilityBadge"), false);
    assert.equal(page.includes("availableOptions"), false);
  });
  it("only repeats the description when a distinct short description exists", () => {
    assert.ok(page.includes("getLeadDescription"));
    assert.equal(getLeadDescription(null, "Full"), null);
    assert.equal(getLeadDescription("", "Full"), null);
    assert.equal(getLeadDescription("  ", "Full"), null);
    assert.equal(getLeadDescription("Full ", " Full"), null);
    assert.equal(getLeadDescription("Short", "Full"), "Short");
  });
});

describe("variant and quantity helpers", () => {
  it("shows size/color only when the name does not already say it", () => {
    assert.equal(getVariantDetailLine({ name: "Black / M", size: "M", color: "Black" }), null);
    assert.equal(getVariantDetailLine({ name: "Classic", size: "M", color: "Black" }), "M · Black");
    assert.equal(getVariantDetailLine({ name: "Classic", size: null, color: "Black" }), "Black");
    assert.equal(getVariantDetailLine({ name: "Classic" }), null);
  });
  it("clamps quantity to [1, stock]", () => {
    assert.equal(clampQuantity(0, 5), 1);
    assert.equal(clampQuantity(-3, 5), 1);
    assert.equal(clampQuantity(9, 5), 5);
    assert.equal(clampQuantity(3, 5), 3);
    assert.equal(clampQuantity(3, 0), 1);
    assert.equal(clampQuantity(Number.NaN, 5), 1);
  });
});

describe("AddToCart component contract (source assertions; no DOM available)", () => {
  const source = readFileSync("components/shared/product/add-to-cart.tsx", "utf8");
  it("groups quantity with a name and a spinbutton with min/max/now", () => {
    assert.ok(source.includes('role="group" aria-labelledby={quantityLabelId}'));
    assert.ok(source.includes('role="spinbutton"'));
    for (const attr of ["aria-valuemin", "aria-valuemax", "aria-valuenow", "aria-valuetext"]) assert.ok(source.includes(attr), attr);
  });
  it("resets the Added state on every quantity change, without an effect", () => {
    assert.match(source, /function changeQuantity[\s\S]*?current === "added" \? "idle"/);
    assert.equal(/useEffect/.test(source), false);
    assert.equal(source.includes("setQuantity((value)"), false);
  });
  it("keeps native radios, disables sold-out variants and the button, with a sold-out label", () => {
    assert.ok(source.includes('type="radio"'));
    assert.ok(source.includes("disabled={unavailable}"));
    assert.ok(source.includes("t.soldOut"));
    assert.ok(source.includes("disabled={soldOut ||"));
    assert.ok(source.includes("if (!selected || selected.stock < quantity) return;"));
  });
  it("sold-out label exists in both locales", () => {
    assert.equal(getTranslations("en").soldOut, "Sold out");
    assert.ok(getTranslations("ar").soldOut.length > 0);
  });
});

describe("gallery", () => {
  it("arrow keys: LTR forward/back with wrap, Home/End, ignores other keys", () => {
    assert.equal(getGalleryTarget("ArrowRight", 0, 3, false), 1);
    assert.equal(getGalleryTarget("ArrowLeft", 0, 3, false), 2);
    assert.equal(getGalleryTarget("ArrowRight", 2, 3, false), 0);
    assert.equal(getGalleryTarget("Home", 2, 3, false), 0);
    assert.equal(getGalleryTarget("End", 0, 3, false), 2);
    assert.equal(getGalleryTarget("Enter", 0, 3, false), null);
    assert.equal(getGalleryTarget("ArrowRight", 0, 0, false), null);
  });
  it("arrow keys swap in RTL", () => {
    assert.equal(getGalleryTarget("ArrowLeft", 0, 3, true), 1);
    assert.equal(getGalleryTarget("ArrowRight", 0, 3, true), 2);
  });
  const source = readFileSync("components/shared/product/product-images.tsx", "utf8");
  it("moves focus with selection and uses roving tabindex", () => {
    assert.ok(source.includes("thumbRefs.current[index]?.focus()"));
    assert.ok(source.includes("select(target, true)"));
    assert.ok(source.includes("tabIndex={selected ? 0 : -1}"));
    assert.ok(source.includes("aria-selected={selected}"));
  });
  it("tracks failed images independently (a set per index), not one shared index", () => {
    assert.equal(source.includes("imageError"), false);
    assert.ok(source.includes("ReadonlySet<number>"));
    assert.ok(source.includes("failed.has(current)"));
    assert.ok(source.includes("failed.has(index)"));
  });
  it("labels the panel with an id that exists exactly once, generated per instance", () => {
    assert.ok(source.includes("useId()"));
    assert.ok(source.includes("aria-labelledby={captionId}"));
    assert.equal((source.match(/id=\{captionId\}/g) ?? []).length, 1);
    assert.equal(source.includes('id="product-gallery-panel"'), false);
  });
  it("renders a single image as a labelled group with no tablist, and multiple as tabs", () => {
    const render = (images: string[]) => renderToStaticMarkup(createElement(ProductImages, { images, alt: "Tee" }));
    const one = render(["/a.jpg"]);
    assert.equal(one.includes('role="tablist"'), false);
    assert.match(one, /role="group" aria-labelledby="([^"]+)-caption"|aria-labelledby="[^"]*-caption"[^>]*role="group"|role="group"[^>]*aria-labelledby/);
    const many = render(["/a.jpg", "/b.jpg", "/c.jpg"]);
    assert.equal((many.match(/role="tab"[^>]*/g) ?? []).length, 3);
    assert.equal((many.match(/aria-selected="true"/g) ?? []).length, 1);
    assert.equal((many.match(/tabindex="0"/g) ?? []).length, 1);
    const target = many.match(/aria-labelledby="([^"]+)"/)![1];
    assert.equal((many.match(new RegExp(`id="${target.replace(/[:]/g, "\\:")}"`, "g")) ?? []).length, 1);
    const ids = Array.from(many.matchAll(/ id="([^"]+)"/g), (m) => m[1]);
    assert.equal(new Set(ids).size, ids.length, "no duplicate ids");
  });
  it("keeps products uncropped (contain) in the gallery", () => {
    assert.equal(source.includes("object-cover"), false);
  });
});
