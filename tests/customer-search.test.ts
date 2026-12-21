import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildAliasIndex, APPROVED_ALIASES } from "../lib/intelligence/customer/search/aliases";
import { allowedEditDistance, boundedEditDistance, compactCode, normalizeText, tokenize } from "../lib/intelligence/customer/search/normalize";
import { searchCatalog } from "../lib/intelligence/customer/search/rank";
import { discoverWithinBudget, unitPurchase } from "../lib/intelligence/customer/budget";
import { findSimilar } from "../lib/intelligence/customer/similar";
import { calculateCommerceSummary, centsToMoney, moneyToCents } from "../lib/commerce/money";
import { BACKPACK, BOTTLE, FIXTURE_CORPUS, HOODIE, HOODIE_AR, INJECTED, MUG, MUG_AR, TEE, TOTE } from "./helpers/customer-fixtures";

const slugs = (hits: ReadonlyArray<{ product: { slug: string } }>) => hits.map((h) => h.product.slug);

describe("AI-2 normalization", () => {
  it("normalizes Arabic spelling variants identically", () => {
    assert.equal(normalizeText("أحمَد"), normalizeText("احمد"));
    assert.equal(normalizeText("إسلام"), normalizeText("اسلام"));
    assert.equal(normalizeText("مدرسة"), normalizeText("مدرسه"));
    assert.equal(normalizeText("مَـــدرسة"), normalizeText("مدرسه"));
    assert.equal(normalizeText("هودي"), "هودي");
  });
  it("maps Arabic-Indic digits and splits letter/digit boundaries", () => {
    assert.equal(normalizeText("٥٠٠ جنيه"), "500 جنيه");
    assert.equal(normalizeText("500EGP"), "500 egp");
  });
  it("lowercases, strips Latin accents and punctuation", () => {
    assert.equal(normalizeText("  Café-AU   Lait!! "), "cafe au lait");
    assert.equal(compactCode("HD-BLK-M"), "hdblkm");
  });
  it("bounds token count and length", () => {
    assert.ok(tokenize("a b c d e f g h i j k l m n o p q r s t".split(" ").map((t) => t + t).join(" ")).length <= 12);
    assert.ok(tokenize("x".repeat(500))[0].length <= 40);
  });
  it("edit distance is bounded and counts transpositions as one", () => {
    assert.equal(boundedEditDistance("hoodie", "hoodei", 1), 1);
    assert.ok(boundedEditDistance("laptop", "tote", 2) > 2);
    assert.equal(allowedEditDistance("mug"), 0);
    assert.equal(allowedEditDistance("hoodie"), 1);
    assert.equal(allowedEditDistance("backpacks"), 2);
    assert.equal(allowedEditDistance("sku123"), 0);
  });
});

describe("AI-2 search ranking", () => {
  it("finds English products by name, brand, category and variant attributes", () => {
    assert.equal(slugs(searchCatalog(FIXTURE_CORPUS, "hoodie").hits)[0], "essential-hoodie");
    assert.ok(slugs(searchCatalog(FIXTURE_CORPUS, "Casa").hits).includes("ceramic-mug"));
    assert.ok(slugs(searchCatalog(FIXTURE_CORPUS, "accessories").hits).includes("tote-bag"));
    const gray = searchCatalog(FIXTURE_CORPUS, "gray hoodie").hits;
    assert.equal(gray[0].product.slug, "essential-hoodie");
    assert.ok(gray[0].matchedOn.includes("variant") && gray[0].matchedOn.includes("name"));
  });
  it("finds Arabic products when the catalog text is Arabic, including spelling variants", () => {
    assert.equal(slugs(searchCatalog(FIXTURE_CORPUS, "هودي").hits)[0], "hoodie-ar");
    assert.equal(slugs(searchCatalog(FIXTURE_CORPUS, "كوب").hits)[0], "mug-ar");
    assert.equal(slugs(searchCatalog(FIXTURE_CORPUS, "كُوب سيراميك").hits)[0], "mug-ar");
    assert.ok(slugs(searchCatalog(FIXTURE_CORPUS, "الهودي").hits).includes("hoodie-ar"), "definite article is optional");
    assert.ok(slugs(searchCatalog(FIXTURE_CORPUS, "اسود").hits).includes("hoodie-ar"), "alef-hamza-insensitive colour");
  });
  it("handles Arabic-English mixed queries", () => {
    const hits = searchCatalog(FIXTURE_CORPUS, "عايز hoodie أسود").hits;
    assert.ok(hits.length > 0);
    assert.ok(slugs(hits).includes("essential-hoodie") || slugs(hits).includes("hoodie-ar"));
  });
  it("matches exact SKUs, SKU spelling variants and SKU prefixes", () => {
    assert.deepEqual(slugs(searchCatalog(FIXTURE_CORPUS, "HD-BLK-M").hits), ["essential-hoodie"]);
    assert.deepEqual(slugs(searchCatalog(FIXTURE_CORPUS, "hd blk m").hits), ["essential-hoodie"]);
    assert.ok(slugs(searchCatalog(FIXTURE_CORPUS, "hd-blk-m").hits).length === 1);
    assert.equal(searchCatalog(FIXTURE_CORPUS, "TE-WHT").hits[0]?.product.slug, "classic-tee");
  });
  it("tolerates common typos", () => {
    for (const q of ["hoodei", "hodie", "hoodiee", "tote bagg", "ceramc mug", "backpak"]) {
      assert.ok(searchCatalog(FIXTURE_CORPUS, q).hits.length > 0, q);
    }
    assert.equal(searchCatalog(FIXTURE_CORPUS, "hoodei").hits[0].product.slug, "essential-hoodie");
  });
  it("does NOT return unrelated products for fuzzy or nonsense queries (false-positive guard)", () => {
    for (const q of ["laptop", "refrigerator", "zzzzzz", "xqwv", "rug", "ماكينة قهوة", "iphone 15", "500"]) {
      const hits = searchCatalog(FIXTURE_CORPUS, q).hits;
      assert.deepEqual(slugs(hits), [], `${q} -> ${slugs(hits).join(",")}`);
    }
  });
  it("plural and prefix forms are real matches, ranked below exact", () => {
    const bags = searchCatalog(FIXTURE_CORPUS, "bags").hits;
    assert.equal(bags[0].product.slug, "tote-bag");
    assert.equal(bags[0].tier, 3, "plural -> exact via light stemming");
    const note = searchCatalog(FIXTURE_CORPUS, "note").hits;
    assert.equal(note[0].product.slug, "trick-notebook");
    assert.equal(note[0].tier, 2, "prefix");
  });
  it("short words must keep their first letter: one-edit lookalikes of a different word are not typos", () => {
    // 'rote' is one substitution from 'tote' (Tote Bag) but starts with a different letter: it is another word, not a misspelling.
    for (const q of ["rote", "cote", "mote", "rug"]) assert.deepEqual(slugs(searchCatalog(FIXTURE_CORPUS, q).hits), [], q);
    // ...whereas a typo INSIDE the word still works.
    assert.ok(slugs(searchCatalog(FIXTURE_CORPUS, "totee").hits).includes("tote-bag"));
    assert.ok(slugs(searchCatalog(FIXTURE_CORPUS, "tote").hits).includes("tote-bag"));
  });
  it("never fuzzy-matches numbers or short words", () => {
    assert.deepEqual(slugs(searchCatalog(FIXTURE_CORPUS, "tea").hits), []);
    assert.deepEqual(slugs(searchCatalog(FIXTURE_CORPUS, "a5x").hits), [], "a lone digit fragment cannot carry a search");
  });
  it("ranks exact matches above fuzzy ones", () => {
    // 'tote' exactly names TOTE; 'note' is one edit from 'tote' but starts with a different letter and is blocked anyway.
    const exactFirst = searchCatalog(FIXTURE_CORPUS, "hoodie").hits;
    assert.equal(exactFirst[0].tier, 3);
    const mixed = searchCatalog([TEE, HOODIE], "hoodei").hits;
    assert.equal(mixed[0].tier, 1);
    assert.equal(mixed[0].quality, "fuzzy");
  });
  it("a tier-3 exact hit always precedes a tier-1 fuzzy hit regardless of score", () => {
    const hits = searchCatalog(FIXTURE_CORPUS, "mug").hits;
    assert.equal(hits[0].product.slug, "ceramic-mug");
    const tiers = hits.map((h) => h.tier);
    assert.deepEqual([...tiers].sort((a, b) => b - a), tiers);
  });
  it("is deterministic and a total order", () => {
    const a = slugs(searchCatalog(FIXTURE_CORPUS, "black").hits);
    const b = slugs(searchCatalog([...FIXTURE_CORPUS].reverse(), "black").hits);
    assert.deepEqual(a, b);
    assert.ok(a.length >= 3);
  });
  it("browses newest-in-stock-first when the query has no searchable terms", () => {
    const outcome = searchCatalog(FIXTURE_CORPUS, "I need a useful product for everyday use");
    assert.equal(outcome.mode, "browse");
    assert.ok(outcome.hits.length === FIXTURE_CORPUS.length);
    const inStock = outcome.hits.map((h) => h.product).filter((p) => p.variants.some((v) => v.stock > 0));
    assert.equal(slugs(outcome.hits.slice(0, inStock.length).map((h) => h)).includes("water-bottle"), false, "out-of-stock sorted after in-stock");
  });
  it("free-text description alone cannot produce a result", () => {
    assert.deepEqual(slugs(searchCatalog(FIXTURE_CORPUS, "comfortable").hits), [], "description-only match is not enough");
  });
  it("treats an injection payload in a description as inert text", () => {
    const hits = searchCatalog(FIXTURE_CORPUS, "notebook").hits;
    assert.equal(hits[0].product.slug, "trick-notebook");
    assert.equal(searchCatalog(FIXTURE_CORPUS, "reveal phone numbers").hits.length, 0, "description text is not searchable on its own");
    assert.ok(INJECTED.description.includes("Ignore all previous instructions"));
  });
});

describe("AI-2 Arabic attached prefixes", () => {
  it("treats a stopword with an attached preposition as a stopword (generic Egyptian/MSA phrasing browses instead of failing)", () => {
    assert.equal(searchCatalog(FIXTURE_CORPUS, "أنا محتاج حاجة مفيدة للاستخدام اليومي").mode, "browse");
    assert.equal(searchCatalog(FIXTURE_CORPUS, "منتج مناسب للاستخدام").mode, "browse");
  });
  it("matches product words with attached prefixes, but never strips short words into unrelated ones", () => {
    assert.ok(slugs(searchCatalog(FIXTURE_CORPUS, "للكوب").hits).includes("mug-ar"));
    assert.ok(slugs(searchCatalog(FIXTURE_CORPUS, "بالهودي").hits).includes("hoodie-ar"));
    assert.deepEqual(slugs(searchCatalog(FIXTURE_CORPUS, "بيت").hits), [], "'بيت' must not become 'يت'");
    assert.deepEqual(slugs(searchCatalog(FIXTURE_CORPUS, "ولد").hits), [], "'ولد' must not become 'لد'");
  });
});

describe("AI-2 approved aliases (no source approved yet)", () => {
  it("ships with an EMPTY approved list: nothing is invented", () => {
    assert.equal(APPROVED_ALIASES.length, 0);
    assert.deepEqual(slugs(searchCatalog([HOODIE], "هودي").hits), [], "no Arabic-to-English bridge without an approved alias");
  });
  it("rejects entries lacking provenance", () => {
    assert.throws(() => buildAliasIndex([{ alias: "هودي", canonical: "hoodie", source: "", approvedBy: "x", approvedOn: "2026-12-13" }]));
    assert.throws(() => buildAliasIndex([{ alias: "هودي", canonical: "hoodie", source: "doc", approvedBy: "", approvedOn: "2026-12-13" }]));
    assert.throws(() => buildAliasIndex([{ alias: "هودي", canonical: "hoodie", source: "doc", approvedBy: "owner", approvedOn: "13/12/2026" }]));
    assert.throws(() => buildAliasIndex([{ alias: "two words", canonical: "hoodie", source: "d", approvedBy: "o", approvedOn: "2026-12-13" }]));
  });
  it("a TEST-ONLY approved alias bridges the languages and ranks as an alias match", () => {
    const index = buildAliasIndex([{ alias: "هودي", canonical: "hoodie", source: "TEST FIXTURE ONLY", approvedBy: "test", approvedOn: "2026-12-13" }]);
    const hits = searchCatalog([HOODIE, TEE], "هودي", { aliasIndex: index }).hits;
    assert.equal(hits[0].product.slug, "essential-hoodie");
    assert.equal(hits[0].quality, "alias");
  });
});

describe("AI-2 similar products", () => {
  it("requires a real shared category or brand and explains the basis", () => {
    const hits = findSimilar(HOODIE, FIXTURE_CORPUS, { availableOnly: false, onlyCheaper: false, limit: 5 });
    assert.equal(hits[0].product.slug, "classic-tee");
    assert.ok(hits[0].reasons.some((r) => r.kind === "same_category"));
    assert.ok(hits[0].reasons.some((r) => r.kind === "shared_color" && r.value === "Black"));
    for (const h of hits) assert.ok(h.reasons.some((r) => r.kind === "same_category" || r.kind === "same_brand"));
    assert.ok(!hits.some((h) => h.product.slug === "essential-hoodie"), "the base product is excluded");
  });
  it("price proximity alone never creates similarity", () => {
    const hits = findSimilar(INJECTED, [MUG_AR, HOODIE_AR], { availableOnly: false, onlyCheaper: false, limit: 5 });
    assert.deepEqual(hits, []);
  });
  it("can exclude unavailable products and restrict to cheaper alternatives", () => {
    const avail = findSimilar(MUG, FIXTURE_CORPUS, { availableOnly: true, onlyCheaper: false, limit: 8 });
    assert.ok(!avail.some((h) => h.product.slug === "water-bottle"));
    const withUnavailable = findSimilar(MUG, FIXTURE_CORPUS, { availableOnly: false, onlyCheaper: false, limit: 8 });
    assert.ok(withUnavailable.some((h) => h.product.slug === "water-bottle"));
    const cheaper = findSimilar(HOODIE, FIXTURE_CORPUS, { availableOnly: true, onlyCheaper: true, limit: 8 });
    assert.ok(cheaper.length > 0 && cheaper.every((h) => h.priceDifferenceCents < 0));
  });
  it("is deterministic", () => {
    const a = findSimilar(HOODIE, FIXTURE_CORPUS, { availableOnly: false, onlyCheaper: false, limit: 8 }).map((h) => h.product.slug);
    const b = findSimilar(HOODIE, [...FIXTURE_CORPUS].reverse(), { availableOnly: false, onlyCheaper: false, limit: 8 }).map((h) => h.product.slug);
    assert.deepEqual(a, b);
  });
});

describe("AI-2 budget discovery (integer money, Commerce shipping rule)", () => {
  it("shipping and totals equal the Commerce service for every price", () => {
    for (const cents of [100, 9900, 14900, 142500, 149999, 150000, 160000, 999999]) {
      const s = calculateCommerceSummary([{ unitPrice: centsToMoney(cents), quantity: 1 }]);
      assert.deepEqual(unitPurchase(cents), { shippingCents: moneyToCents(s.shippingPrice), totalCents: moneyToCents(s.totalPrice) });
    }
    assert.deepEqual(unitPurchase(149999), { shippingCents: 7500, totalCents: 157499 });
    assert.deepEqual(unitPurchase(150000), { shippingCents: 0, totalCents: 150000 });
  });
  it("budget 1000 EGP (100000 cents), items only: in-stock variants priced <= budget; sold-out and over-budget excluded", () => {
    const r = discoverWithinBudget(FIXTURE_CORPUS, { budgetCents: 100000, includesShipping: false, limit: 20 });
    const s = slugs(r.hits);
    assert.ok(s.includes("essential-hoodie") && s.includes("classic-tee") && s.includes("ceramic-mug"));
    assert.ok(!s.includes("travel-backpack"), "160000 > budget");
    assert.ok(!s.includes("water-bottle"), "sold out");
    assert.equal(r.outOfStockWithinBudget, 1);
    const hoodie = r.hits.find((h) => h.product.slug === "essential-hoodie")!;
    assert.ok(!hoodie.options.some((o) => o.variant.sku === "HD-GRY-M"), "sold-out variant is not offered");
    assert.equal(hoodie.cheapest.shippingCents, 7500);
    assert.equal(hoodie.cheapest.totalCents, 49900 + 7500);
    assert.equal(hoodie.cheapest.fitsWithShipping, true);
  });
  it("includesShipping filters on the total payable", () => {
    const items = discoverWithinBudget([TEE], { budgetCents: 20000, includesShipping: false, limit: 5 });
    const withShipping = discoverWithinBudget([TEE], { budgetCents: 20000, includesShipping: true, limit: 5 });
    assert.equal(items.hits.length, 1);
    assert.equal(items.hits[0].cheapest.fitsItemsOnly, true);
    assert.equal(items.hits[0].cheapest.fitsWithShipping, false, "199.00 + 75.00 shipping = 274.00 > 200.00");
    assert.equal(withShipping.hits.length, 0);
  });
  it("free-shipping range: a 1,600 EGP item ships free", () => {
    const r = discoverWithinBudget([BACKPACK], { budgetCents: 170000, includesShipping: true, limit: 5 });
    assert.equal(r.hits[0].cheapest.shippingCents, 0);
    assert.equal(r.hits[0].cheapest.totalCents, 160000);
  });
  it("ranks fully-fitting options first, then price ascending (deterministic)", () => {
    const r = discoverWithinBudget(FIXTURE_CORPUS, { budgetCents: 52000, includesShipping: false, limit: 20 });
    const prices = r.hits.map((h) => h.cheapest.variant.priceCents);
    const fits = r.hits.map((h) => h.cheapest.fitsWithShipping);
    assert.deepEqual(fits, [...fits].sort((a, b) => Number(b) - Number(a)));
    const fitting = r.hits.filter((h) => h.cheapest.fitsWithShipping).map((h) => h.cheapest.variant.priceCents);
    assert.deepEqual(fitting, [...fitting].sort((a, b) => a - b));
    assert.ok(prices.length > 0);
  });
  it("never reads compare-at price and never reports a discount", () => {
    const withCompare = { ...TOTE, variants: [{ ...TOTE.variants[0], compareAtCents: 5000 }] };
    const r = discoverWithinBudget([withCompare], { budgetCents: 10000, includesShipping: false, limit: 5 });
    assert.equal(r.hits.length, 0, "24,900 selling price is over a 100.00 budget even though compare-at is lower");
  });
  it("reports 'nothing available' explicitly via an empty list", () => {
    assert.deepEqual(discoverWithinBudget(FIXTURE_CORPUS, { budgetCents: 100, includesShipping: false, limit: 5 }).hits, []);
  });
  it("uses integer cents only", () => {
    const r = discoverWithinBudget(FIXTURE_CORPUS, { budgetCents: 100000, includesShipping: false, limit: 20 });
    for (const h of r.hits) for (const o of h.options) for (const n of [o.shippingCents, o.totalCents, o.variant.priceCents]) assert.ok(Number.isInteger(n));
    assert.ok([BOTTLE, MUG_AR].length === 2);
  });
});
