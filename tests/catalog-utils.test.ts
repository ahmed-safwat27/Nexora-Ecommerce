import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { catalogUrl, getCatalogSortPrice, parseCatalogQuery } from "../lib/catalog-utils";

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
      sort: "rating",
    });

    assert.equal(
      catalogUrl(query, 2),
      "/search?q=air+max&category=Shoes&sort=rating&page=2",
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
