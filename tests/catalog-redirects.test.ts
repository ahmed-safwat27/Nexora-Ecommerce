import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { getCanonicalListingRedirect } from "../lib/catalog-utils";

const canon = (path: string) => {
  const url = new URL(path, "http://x.test");
  return getCanonicalListingRedirect(url.pathname, url.searchParams);
};

describe("getCanonicalListingRedirect (pure, used by proxy.ts)", () => {
  it("leaves canonical URLs alone (no redirect loops)", () => {
    for (const path of ["/search", "/search?q=a", "/search?page=2", "/search?sort=price-low&page=3", "/categories/shoes", "/categories/shoes?page=2", "/other?page=1", "/categories"]) {
      assert.equal(canon(path), null, path);
    }
  });
  it("canonicalises category page params", () => {
    assert.equal(canon("/categories/shoes?page=1"), "/categories/shoes");
    assert.equal(canon("/categories/shoes?page=abc"), "/categories/shoes");
    assert.equal(canon("/categories/shoes?page=0"), "/categories/shoes");
    assert.equal(canon("/categories/shoes?page=-3"), "/categories/shoes");
    assert.equal(canon("/categories/shoes?page=01"), "/categories/shoes");
    assert.equal(canon("/categories/shoes?page=2.5"), "/categories/shoes");
    assert.equal(canon("/categories/shoes?page="), "/categories/shoes");
    assert.equal(canon("/categories/shoes?page=99999"), "/categories/shoes?page=1000");
    assert.equal(canon("/categories/shoes/?page=1"), "/categories/shoes");
  });
  it("keeps the category slug segment exactly as requested", () => {
    assert.equal(canon("/categories/caf%C3%A9?page=1"), "/categories/caf%C3%A9");
  });
  it("canonicalises search page and sort params, keeping q/category", () => {
    assert.equal(canon("/search?page=1"), "/search");
    assert.equal(canon("/search?page=abc"), "/search");
    assert.equal(canon("/search?sort=rating"), "/search");
    assert.equal(canon("/search?sort=newest"), "/search");
    assert.equal(canon("/search?q=shirt&page=1"), "/search?q=shirt");
    assert.equal(canon("/search?q=shirt&category=bags&sort=price-high&page=0"), "/search?q=shirt&category=bags&sort=price-high");
  });
  it("is idempotent: a canonical target never redirects again", () => {
    for (const path of ["/search?page=1", "/search?sort=rating&page=x", "/categories/a?page=0", "/categories/a?page=007"]) {
      const target = canon(path);
      assert.ok(target);
      assert.equal(canon(target), null, `${path} -> ${target}`);
    }
  });
});

describe("redirect-before-streaming structure invariants", () => {
  it("no loading.tsx above or on the catalog routes (a fallback would turn redirect() into 200 + meta refresh)", () => {
    for (const file of ["app/loading.tsx", "app/(catalog)/loading.tsx", "app/(catalog)/categories/loading.tsx", "app/(catalog)/categories/[slug]/loading.tsx", "app/(catalog)/search/loading.tsx"]) {
      assert.equal(existsSync(file), false, `${file} must not exist`);
    }
    assert.ok(existsSync("app/(catalog)/layout.tsx"));
  });
  for (const file of ["app/(catalog)/categories/[slug]/page.tsx", "app/(catalog)/search/page.tsx"]) {
    it(`${file}: every redirect()/notFound() decision runs before the first <Suspense>`, () => {
      const source = readFileSync(file, "utf8");
      const firstSuspense = source.indexOf("<Suspense fallback");
      assert.ok(firstSuspense > 0);
      for (const marker of ["redirect(", "isPageOutOfRange(", "countCatalogProducts("]) {
        const at = source.indexOf(marker, source.indexOf("export default"));
        assert.ok(at > 0 && at < firstSuspense, `${marker} must come before <Suspense>`);
      }
    });
  }
  it("(catalog) layout is identical to (root) layout in shell and content width", () => {
    const norm = (f: string) => readFileSync(f, "utf8").replace(/^\s*\/\/.*$/gm, "").replace(/export default function \w+/, "export default function L").replace(/\s+/g, " ").trim();
    assert.equal(norm("app/(catalog)/layout.tsx"), norm("app/(root)/layout.tsx"));
  });
  it("proxy delegates to the pure canonicaliser with a permanent redirect and no DB access", () => {
    const proxy = readFileSync("proxy.ts", "utf8");
    assert.ok(proxy.includes("getCanonicalListingRedirect"));
    assert.ok(proxy.includes("308"));
    assert.equal(/^import .*prisma/im.test(proxy), false, "proxy must not import Prisma");
  });
});
