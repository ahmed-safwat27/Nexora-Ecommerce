/**
 * HTTP-level redirect regression tests. They assert the real status code and
 * `Location` header of a running production build (`next build && next start`),
 * never "the browser eventually lands on the right URL".
 *
 *   HTTP_TEST_BASE_URL=http://127.0.0.1:3100 npm test
 *
 * Needs the seeded database the server is connected to (category `clothing`
 * with fewer than 13 products, unless HTTP_TEST_CATEGORY is set). Skipped when
 * HTTP_TEST_BASE_URL is not set, like the other environment-dependent suites.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

const base = process.env.HTTP_TEST_BASE_URL;
const category = process.env.HTTP_TEST_CATEGORY ?? "clothing";
const skip = !base;

async function get(path: string, init: RequestInit = {}) {
  const response = await fetch(new URL(path, base), { redirect: "manual", ...init });
  const body = await response.text();
  const location = response.headers.get("location");
  return { status: response.status, location: location ? new URL(location, base).pathname + new URL(location, base).search : null, body, headers: response.headers };
}
const metaRefresh = (body: string) => /http-equiv="refresh"|__next-page-redirect/.test(body);

describe("HTTP redirects: syntactic canonicalisation (proxy, 308)", { skip }, () => {
  const cases: Array<[string, string]> = [
    [`/categories/${category}?page=1`, `/categories/${category}`],
    [`/categories/${category}?page=abc`, `/categories/${category}`],
    [`/categories/${category}?page=0`, `/categories/${category}`],
    [`/categories/${category}?page=-3`, `/categories/${category}`],
    [`/categories/${category}?page=01`, `/categories/${category}`],
    ["/search?page=1", "/search"],
    ["/search?page=abc", "/search"],
    ["/search?sort=rating", "/search"],
    ["/search?sort=newest", "/search"],
    ["/search?q=shirt&page=1", "/search?q=shirt"],
    ["/search?q=shirt&category=bags&sort=price-high&page=0", "/search?q=shirt&category=bags&sort=price-high"],
  ];
  for (const [from, to] of cases) {
    it(`${from} -> 308 ${to}`, async () => {
      const r = await get(from);
      assert.equal(r.status, 308);
      assert.equal(r.location, to);
      assert.equal(metaRefresh(r.body), false);
      assert.ok(r.headers.get("content-security-policy"), "security headers still applied to the redirect");
    });
  }
  it("HEAD requests are canonicalised too", async () => {
    const r = await get("/search?page=1", { method: "HEAD" });
    assert.equal(r.status, 308);
  });
});

describe("HTTP redirects: out-of-range pages (page, 307, before streaming)", { skip }, () => {
  it("category page beyond the last page -> 307 to the last page", async () => {
    const r = await get(`/categories/${category}?page=500`);
    assert.equal(r.status, 307);
    assert.ok(r.location === `/categories/${category}` || /^\/categories\/[^?]+\?page=\d+$/.test(r.location ?? ""), r.location ?? "");
    assert.equal(metaRefresh(r.body), false);
  });
  it("search beyond the last page keeps q/sort and -> 307", async () => {
    const r = await get("/search?sort=price-low&page=500");
    assert.equal(r.status, 307);
    assert.ok((r.location ?? "").startsWith("/search?sort=price-low"), r.location ?? "");
  });
  it("search with a query beyond the last page -> 307 (page 1 when no results)", async () => {
    const r = await get("/search?q=zzzz-no-such-product&page=4");
    assert.equal(r.status, 307);
    assert.equal(r.location, "/search?q=zzzz-no-such-product");
  });
});

describe("HTTP: canonical pages stay 200/404 with the indexing policy", { skip }, () => {
  it("category page 200, self-canonical, streams real content", async () => {
    const r = await get(`/categories/${category}`);
    assert.equal(r.status, 200);
    assert.ok(r.body.includes(`rel="canonical" href="https://`) && r.body.includes(`/categories/${category}"`));
    assert.ok(r.body.includes("/product/"));
  });
  it("unknown category is a real 404", async () => {
    const r = await get("/categories/definitely-not-a-category");
    assert.equal(r.status, 404);
  });
  it("/search is indexable with a canonical; filtered/sorted variants are noindex,follow", async () => {
    const plain = await get("/search");
    assert.equal(plain.status, 200);
    assert.ok(/name="robots" content="index, follow"/.test(plain.body));
    assert.ok(/rel="canonical" href="https:\/\/[^"]+\/search"/.test(plain.body));
    for (const url of ["/search?q=shirt", "/search?sort=price-low", `/search?category=${category}`]) {
      const r = await get(url);
      assert.equal(r.status, 200, url);
      assert.ok(/name="robots" content="noindex, follow"/.test(r.body), url);
      assert.equal(/rel="canonical"/.test(r.body), false, url);
    }
  });
  it("pages still stream a loading fallback ahead of the results", async () => {
    const r = await get("/search");
    assert.ok(r.body.includes('aria-busy="true"'));
  });
});
