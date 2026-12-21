import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  MAX_CATALOG_PAGE,
  buildPageHref,
  catalogUrl,
  categoryUrl,
  clampPage,
  getCatalogSortPrice,
  getEffectiveSortPrice,
  getPageOffset,
  getPaginationItems,
  getTotalPages,
  isPageOutOfRange,
  normalizePage,
  parseCatalogQuery,
  sortIdsByEffectivePrice,
} from "../lib/catalog-utils";

describe("catalog queries", () => {
  it("normalizes valid search parameters", () => {
    assert.deepEqual(
      parseCatalogQuery({
        q: "  running shoe ",
        category: " Shoes ",
        sort: "price-low",
        page: "3",
      }),
      { q: "running shoe", category: "Shoes", sort: "price-low", page: 3 },
    );
  });

  it("falls back safely for malformed filters", () => {
    assert.deepEqual(parseCatalogQuery({ sort: "unknown", page: "-10" }), {
      q: "",
      category: "",
      sort: "newest",
      page: 1,
    });
  });

  it("uses the first value for duplicate query parameters", () => {
    assert.equal(parseCatalogQuery({ q: ["first", "second"] }).q, "first");
  });

  it("generates canonical pagination URLs without empty defaults", () => {
    const query = parseCatalogQuery({
      q: "air max",
      category: "Shoes",
      sort: "price-high",
    });

    assert.equal(
      catalogUrl(query, 2),
      "/search?q=air+max&category=Shoes&sort=price-high&page=2",
    );
    assert.equal(catalogUrl(parseCatalogQuery({})), "/search");
  });

  it("uses the lowest active variant as the catalog sort price", () => {
    assert.equal(getCatalogSortPrice([
      { price: "120.00", status: "ACTIVE" },
      { price: "80.00", status: "ACTIVE" },
      { price: "50.00", status: "ARCHIVED" },
    ]), "80.00");
  });
});

describe("page normalization", () => {
  it("defaults missing and invalid values to page 1", () => {
    for (const value of [undefined, null, "", "abc", "0", "-4", "2.5", "1e3", "NaN", "Infinity", " ", {}, [], 0, -1, 1.5, Number.NaN]) {
      assert.equal(normalizePage(value), 1, String(value));
    }
  });
  it("accepts positive integers, strings and first array value", () => {
    assert.equal(normalizePage("3"), 3);
    assert.equal(normalizePage(" 7 "), 7);
    assert.equal(normalizePage(5), 5);
    assert.equal(normalizePage(["4", "9"]), 4);
  });
  it("caps absurd values so offsets stay bounded", () => {
    assert.equal(normalizePage("999999999"), MAX_CATALOG_PAGE);
    assert.equal(normalizePage("99999999999999999999"), 1);
    assert.ok(getPageOffset(MAX_CATALOG_PAGE) <= 12 * MAX_CATALOG_PAGE);
  });
  it("parseCatalogQuery uses the shared normalizer and drops rating sort", () => {
    assert.equal(parseCatalogQuery({ page: "0" }).page, 1);
    assert.equal(parseCatalogQuery({ page: "abc" }).page, 1);
    assert.equal(parseCatalogQuery({ page: "2.7" }).page, 1);
    assert.equal(parseCatalogQuery({ sort: "rating" }).sort, "newest");
  });
});

describe("page math", () => {
  it("computes total pages, offsets and clamping", () => {
    assert.equal(getTotalPages(0), 1);
    assert.equal(getTotalPages(12), 1);
    assert.equal(getTotalPages(13), 2);
    assert.equal(getTotalPages(Number.NaN), 1);
    assert.equal(getPageOffset(1), 0);
    assert.equal(getPageOffset(3), 24);
    assert.equal(clampPage(9, 4), 4);
    assert.equal(clampPage(2, 4), 2);
    assert.equal(clampPage(5, 0), 1);
  });
  it("flags out-of-range pages", () => {
    assert.equal(isPageOutOfRange(5, 4), true);
    assert.equal(isPageOutOfRange(4, 4), false);
    assert.equal(isPageOutOfRange(2, 1), true);
    assert.equal(isPageOutOfRange(1, 1), false);
  });
});

describe("listing URLs", () => {
  it("page 1 is canonical without ?page", () => {
    assert.equal(categoryUrl("shoes"), "/categories/shoes");
    assert.equal(categoryUrl("shoes", 1), "/categories/shoes");
    assert.equal(categoryUrl("shoes", 2), "/categories/shoes?page=2");
    assert.equal(categoryUrl("a b"), "/categories/a%20b");
  });
  it("buildPageHref preserves unrelated params, replaces page and omits empties", () => {
    assert.equal(buildPageHref("/search", { q: "air", sort: "price-low", category: "", page: "9" }, 3), "/search?q=air&sort=price-low&page=3");
    assert.equal(buildPageHref("/search", new URLSearchParams("q=air&page=4&utm=x"), 1), "/search?q=air&utm=x");
    assert.equal(buildPageHref("/search", {}, 1), "/search");
  });
  it("builds pagination items with ellipses and no single-page gaps", () => {
    assert.deepEqual(getPaginationItems(1, 1), [1]);
    assert.deepEqual(getPaginationItems(1, 4), [1, 2, 3, 4]);
    assert.deepEqual(getPaginationItems(1, 5), [1, 2, "ellipsis-end", 5]);
    assert.deepEqual(getPaginationItems(1, 20), [1, 2, "ellipsis-end", 20]);
    assert.deepEqual(getPaginationItems(10, 20), [1, "ellipsis-start", 9, 10, 11, "ellipsis-end", 20]);
    assert.deepEqual(getPaginationItems(20, 20), [1, "ellipsis-start", 19, 20]);
    assert.deepEqual(getPaginationItems(3, 5), [1, 2, 3, 4, 5]);
  });
});

describe("deterministic effective-price sorting", () => {
  const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, n));
  const v = (price: string, stock: number, status: "ACTIVE" | "ARCHIVED" = "ACTIVE") => ({ price, stock, status });

  it("ignores sold-out variants when an available variant exists", () => {
    assert.equal(getEffectiveSortPrice([v("10.00", 0), v("40.00", 3)]), 4000);
    assert.equal(getEffectiveSortPrice([v("10.00", 0), v("40.00", 3), v("25.00", 1)]), 2500);
  });
  it("falls back to the lowest active price when everything is sold out", () => {
    assert.equal(getEffectiveSortPrice([v("30.00", 0), v("20.00", 0)]), 2000);
  });
  it("ignores archived variants and returns null with no active variants", () => {
    assert.equal(getEffectiveSortPrice([v("1.00", 5, "ARCHIVED"), v("9.00", 1)]), 900);
    assert.equal(getEffectiveSortPrice([v("1.00", 5, "ARCHIVED")]), null);
    assert.equal(getEffectiveSortPrice([]), null);
  });
  it("breaks equal prices by newest first, then id", () => {
    const entries = [
      { id: "c", createdAt: at(1), variants: [v("10.00", 1)] },
      { id: "b", createdAt: at(5), variants: [v("10.00", 1)] },
      { id: "a", createdAt: at(5), variants: [v("10.00", 1)] },
      { id: "d", createdAt: at(9), variants: [v("5.00", 1)] },
    ];
    assert.deepEqual(sortIdsByEffectivePrice(entries, "asc"), ["d", "a", "b", "c"]);
    assert.deepEqual(sortIdsByEffectivePrice(entries, "desc"), ["a", "b", "c", "d"]);
  });
  it("uses the available variant's price, not a sold-out cheaper one", () => {
    const entries = [
      { id: "soldout-cheap", createdAt: at(1), variants: [v("5.00", 0), v("50.00", 2)] },
      { id: "plain", createdAt: at(2), variants: [v("20.00", 4)] },
    ];
    assert.deepEqual(sortIdsByEffectivePrice(entries, "asc"), ["plain", "soldout-cheap"]);
  });
  it("is stable regardless of input order and across repeated runs", () => {
    const base = Array.from({ length: 40 }, (_, i) => ({
      id: `p${String(i).padStart(2, "0")}`,
      createdAt: at(i % 3),
      variants: [v(String(10 + (i % 4)) + ".00", i % 5 === 0 ? 0 : 2)],
    }));
    const expected = sortIdsByEffectivePrice(base, "asc");
    for (let run = 0; run < 5; run += 1) {
      const shuffled = [...base].sort(() => Math.random() - 0.5);
      assert.deepEqual(sortIdsByEffectivePrice(shuffled, "asc"), expected);
    }
    assert.equal(new Set(expected).size, base.length);
  });
  it("no product repeats or disappears across 12-item pages", () => {
    const all = Array.from({ length: 30 }, (_, i) => ({ id: `x${i}`, createdAt: at(0), variants: [v("10.00", 1)] }));
    const ids = sortIdsByEffectivePrice(all, "desc");
    const pages = [0, 1, 2].flatMap((p) => ids.slice(p * 12, p * 12 + 12));
    assert.equal(new Set(pages).size, 30);
  });
  it("places products without a price last in both directions", () => {
    const entries = [
      { id: "none", createdAt: at(9), variants: [] },
      { id: "one", createdAt: at(1), variants: [v("9.00", 1)] },
    ];
    assert.deepEqual(sortIdsByEffectivePrice(entries, "asc"), ["one", "none"]);
    assert.deepEqual(sortIdsByEffectivePrice(entries, "desc"), ["one", "none"]);
  });
});
