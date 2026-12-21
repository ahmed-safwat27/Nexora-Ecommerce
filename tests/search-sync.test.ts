import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it, mock } from "node:test";

import { CatalogSearchController, searchApiUrl, type RawCatalogResult } from "../lib/catalog-search-controller";
import { getCanonicalCatalogRedirect, getSearchIndexing, parseCatalogQuery } from "../lib/catalog-utils";

const raw = (label: string, extra: Partial<RawCatalogResult> = {}): RawCatalogResult => ({
  products: [], categories: [{ id: "c1", name: "Shoes", slug: "shoes" }], page: 1, totalPages: 1, totalProducts: label.length, ...extra,
});

type Pending = { url: string; signal: AbortSignal; resolve: (value: RawCatalogResult) => void; reject: (error: unknown) => void };

function harness(query = parseCatalogQuery({ q: "shirt" }), initial = raw("shirt")) {
  const pending: Pending[] = [];
  const urls: string[] = [];
  const controller = new CatalogSearchController(query, initial, {
    debounceMs: 300,
    replaceUrl: (url) => urls.push(url),
    fetchJson: (url, signal) => new Promise((resolve, reject) => {
      pending.push({ url, signal, resolve, reject });
      signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    }),
  });
  return { controller, pending, urls };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));

describe("search state synchronisation (regression: new query submitted while on /search)", () => {
  it("adopts a new server snapshot: input, applied query and results all follow", () => {
    const { controller } = harness();
    assert.equal(controller.getSnapshot().q, "shirt");
    const next = raw("mug!!", { totalProducts: 7 });
    controller.adoptServer(parseCatalogQuery({ q: "mug", sort: "price-low" }), next);
    const state = controller.getSnapshot();
    assert.equal(state.q, "mug");
    assert.equal(state.sort, "price-low");
    assert.equal(state.applied.q, "mug");
    assert.equal(state.result.totalProducts, 7);
    assert.equal(state.isLoading, false);
  });

  it("treats a new server payload object as a new render even with identical content", () => {
    const { controller } = harness();
    controller.setQuery("typing");
    const before = controller.getSnapshot();
    controller.adoptServer(parseCatalogQuery({ q: "shirt" }), raw("shirt"));
    // a *different* object with same content is a new server render and is adopted
    assert.notEqual(controller.getSnapshot(), before);
  });

  it("keeps the user's typing when React re-renders with the same snapshot object", () => {
    const initial = raw("shirt");
    const { controller } = harness(parseCatalogQuery({ q: "shirt" }), initial);
    controller.setQuery("shirts");
    const before = controller.getSnapshot();
    controller.adoptServer(parseCatalogQuery({ q: "shirt" }), initial);
    assert.equal(controller.getSnapshot(), before);
    assert.equal(controller.getSnapshot().q, "shirts");
  });

  it("works when the new server query equals the one the URL showed before (b -> a)", async () => {
    const { controller, pending } = harness(parseCatalogQuery({ q: "a" }), raw("a"));
    controller.setQuery("b");
    controller.flush();
    pending[0].resolve(raw("bb", { totalProducts: 2 }));
    await tick();
    assert.equal(controller.getSnapshot().applied.q, "b");
    // header search submits "a" again: server renders a fresh payload for q=a
    controller.adoptServer(parseCatalogQuery({ q: "a" }), raw("a", { totalProducts: 1 }));
    assert.equal(controller.getSnapshot().q, "a");
    assert.equal(controller.getSnapshot().result.totalProducts, 1);
  });

  it("a pending debounce for the old query cannot fire after adopting a new one", () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const { controller, pending } = harness();
      controller.setQuery("shirts");
      controller.adoptServer(parseCatalogQuery({ q: "mug" }), raw("mug!"));
      mock.timers.tick(1000);
      assert.equal(pending.length, 0);
      assert.equal(controller.getSnapshot().q, "mug");
    } finally {
      mock.timers.reset();
    }
  });
});

describe("stale and aborted requests", () => {
  it("a slow response for an old query cannot overwrite a newer one", async () => {
    const { controller, pending, urls } = harness();
    controller.setQuery("old");
    controller.flush();
    controller.setQuery("new");
    controller.flush();
    assert.equal(pending.length, 2);
    assert.equal(pending[0].signal.aborted, true);
    pending[1].resolve(raw("new-result", { totalProducts: 11 }));
    await tick();
    pending[0].resolve(raw("old-result", { totalProducts: 99 }));
    await tick();
    assert.equal(controller.getSnapshot().result.totalProducts, 11);
    assert.deepEqual(urls, ["/search?q=new"]);
    assert.equal(controller.getSnapshot().isLoading, false);
  });

  it("a late response that ignores abort is still dropped", async () => {
    const { controller, pending } = harness();
    controller.setCategory("shoes");
    controller.setSort("price-high");
    pending[1].resolve(raw("fresh", { totalProducts: 5 }));
    await tick();
    pending[0].resolve(raw("stale!!", { totalProducts: 50 }));
    await tick();
    assert.equal(controller.getSnapshot().result.totalProducts, 5);
  });

  it("a response arriving after adopting a server snapshot is ignored", async () => {
    const { controller, pending } = harness();
    controller.setCategory("shoes");
    controller.adoptServer(parseCatalogQuery({ q: "mug" }), raw("mug", { totalProducts: 3 }));
    pending[0].resolve(raw("late", { totalProducts: 77 }));
    await tick();
    assert.equal(controller.getSnapshot().result.totalProducts, 3);
    assert.equal(controller.getSnapshot().q, "mug");
  });

  it("surfaces an error, and retrying the same filters re-requests", async () => {
    const { controller, pending } = harness();
    controller.setCategory("shoes");
    pending[0].reject(new Error("boom"));
    await tick();
    assert.equal(controller.getSnapshot().error, true);
    assert.equal(controller.getSnapshot().isLoading, false);
    controller.flush();
    assert.equal(pending.length, 2);
    assert.equal(controller.getSnapshot().error, false);
  });

  it("debounces typing into a single request and keeps the input responsive", () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const { controller, pending } = harness();
      for (const value of ["s", "sh", "shi", "shir"]) controller.setQuery(value);
      assert.equal(controller.getSnapshot().q, "shir");
      assert.equal(pending.length, 0);
      mock.timers.tick(300);
      assert.equal(pending.length, 1);
      assert.equal(pending[0].url, "/api/search?q=shir");
    } finally {
      mock.timers.reset();
    }
  });
});

describe("search pagination and URL state", () => {
  it("changing a filter resets to page 1; paging keeps filters; URL mirrors applied state", async () => {
    const { controller, pending, urls } = harness(parseCatalogQuery({ q: "shirt", sort: "price-low" }), raw("shirt", { page: 1, totalPages: 4 }));
    controller.goToPage(3);
    assert.equal(pending[0].url, "/api/search?q=shirt&sort=price-low&page=3");
    pending[0].resolve(raw("p3", { page: 3, totalPages: 4 }));
    await tick();
    assert.equal(urls.at(-1), "/search?q=shirt&sort=price-low&page=3");
    assert.equal(controller.getSnapshot().applied.page, 3);
    controller.setCategory("shoes");
    assert.equal(pending[1].url, "/api/search?q=shirt&category=shoes&sort=price-low");
  });

  it("does not refetch when the page requested is already applied", () => {
    const { controller, pending } = harness();
    controller.goToPage(1);
    assert.equal(pending.length, 0);
  });

  it("builds the unchanged /api/search contract", () => {
    assert.equal(searchApiUrl(parseCatalogQuery({})), "/api/search?");
    assert.equal(searchApiUrl(parseCatalogQuery({ q: "a b", category: "x", sort: "price-high", page: "2" })), "/api/search?q=a+b&category=x&sort=price-high&page=2");
  });
});

describe("canonical redirects and indexing policy", () => {
  it("redirects malformed page/sort (including retired rating) to the canonical URL", () => {
    const check = (raw: Record<string, string>) => getCanonicalCatalogRedirect(raw, parseCatalogQuery(raw));
    assert.equal(check({ page: "abc" }), "/search");
    assert.equal(check({ page: "0" }), "/search");
    assert.equal(check({ page: "-2", q: "x" }), "/search?q=x");
    assert.equal(check({ page: "1" }), "/search");
    assert.equal(check({ sort: "rating", q: "x" }), "/search?q=x");
    assert.equal(check({ sort: "newest" }), "/search");
    assert.equal(check({ q: "x", sort: "price-low", page: "2" }), null);
    assert.equal(check({}), null);
  });
  it("only the unfiltered catalog is indexable", () => {
    assert.deepEqual(getSearchIndexing(parseCatalogQuery({})), { index: true, canonical: "/search" });
    assert.deepEqual(getSearchIndexing(parseCatalogQuery({ page: "2" })), { index: true, canonical: "/search?page=2" });
    assert.equal(getSearchIndexing(parseCatalogQuery({ q: "x" })).index, false);
    assert.equal(getSearchIndexing(parseCatalogQuery({ category: "shoes" })).index, false);
    assert.equal(getSearchIndexing(parseCatalogQuery({ sort: "price-low" })).index, false);
  });
});

describe("component wiring", () => {
  const component = readFileSync("components/shared/catalog/catalog-search.tsx", "utf8");
  const page = readFileSync("app/(catalog)/search/page.tsx", "utf8");
  it("uses the controller + shared pager, no rating sort, no inline pager", () => {
    assert.ok(component.includes("adoptServer(initialQuery, initialResult)"));
    assert.ok(component.includes("<Pagination"));
    assert.equal(component.includes("rating"), false);
    assert.equal(component.includes("key="), true); // option keys only
    assert.equal(/<Link/.test(component), false);
  });
  it("search page canonicalises and redirects out-of-range pages", () => {
    assert.ok(page.includes("getCanonicalCatalogRedirect"));
    assert.ok(page.includes("isPageOutOfRange"));
    assert.ok(page.includes("robots"));
  });
});
