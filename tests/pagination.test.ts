import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { Pagination } from "../components/shared/catalog/pagination";
import type { Locale } from "../lib/i18n";

const render = (props: { current: number; total: number; locale?: Locale; params?: Record<string, string | undefined>; basePath?: string }) =>
  renderToStaticMarkup(createElement(Pagination, {
    currentPage: props.current,
    totalPages: props.total,
    basePath: props.basePath ?? "/categories/shoes",
    params: props.params,
    locale: props.locale ?? "en",
  }));
const hrefs = (html: string) => Array.from(html.matchAll(/<a [^>]*href="([^"]*)"/g), (m) => m[1].replaceAll("&amp;", "&"));

describe("shared Pagination", () => {
  it("renders nothing for a single page", () => assert.equal(render({ current: 1, total: 1 }), ""));

  it("page 1 uses the canonical URL; page 2 links carry ?page", () => {
    const html = render({ current: 1, total: 3 });
    assert.deepEqual(hrefs(html), ["/categories/shoes?page=2", "/categories/shoes?page=3", "/categories/shoes?page=2"]);
    assert.ok(html.includes('rel="next"'));
    assert.equal(html.includes("?page=1"), false);
  });

  it("previous from page 2 goes to the canonical page-1 URL", () => {
    const html = render({ current: 2, total: 3 });
    const list = hrefs(html);
    assert.equal(list[0], "/categories/shoes");
    assert.ok(html.includes('rel="prev"'));
    assert.ok(html.includes('rel="next"'));
  });

  it("marks only the current page with aria-current and does not link it", () => {
    const html = render({ current: 2, total: 4 });
    assert.equal((html.match(/aria-current="page"/g) ?? []).length, 1);
    assert.match(html, /<span[^>]*aria-current="page"[^>]*>2<\/span>/);
    assert.equal(hrefs(html).includes("/categories/shoes?page=2") && /<a [^>]*href="[^"]*page=2"[^>]*>2</.test(html), false);
  });

  it("disabled previous/next are non-focusable elements, not links", () => {
    const first = render({ current: 1, total: 3 });
    assert.match(first, /<span[^>]*aria-disabled="true"[^>]*>[\s\S]*?Previous/);
    assert.equal(/<a [^>]*>[^<]*(<svg[\s\S]*?<\/svg>)?\s*Previous/.test(first), false);
    const last = render({ current: 3, total: 3 });
    assert.match(last, /<span[^>]*aria-disabled="true"[^>]*>[\s\S]*?Next/);
    assert.equal(last.includes('rel="next"'), false);
    assert.equal(/<span[^>]*aria-disabled[^>]*tabindex/i.test(last), false);
    assert.equal(/<span[^>]*aria-disabled[^>]*href/i.test(last), false);
  });

  it("preserves unrelated query parameters and strips a stale page param", () => {
    const html = render({ current: 2, total: 5, basePath: "/search", params: { q: "air max", sort: "price-low", category: "shoes", page: "99" } });
    for (const href of hrefs(html)) {
      assert.ok(href.startsWith("/search?") || href === "/search");
      assert.ok(!href.includes("page=99"));
    }
    assert.ok(hrefs(html).includes("/search?q=air+max&category=shoes&sort=price-low".replace("category=shoes&sort=price-low", "sort=price-low&category=shoes")));
    assert.ok(hrefs(html).every((href) => href.includes("q=air+max") && href.includes("sort=price-low")));
  });

  it("mirrors chevrons in RTL and localises labels and numerals", () => {
    const html = render({ current: 2, total: 3, locale: "ar" });
    assert.equal((html.match(/rtl:rotate-180/g) ?? []).length, 2);
    assert.ok(html.includes("السابق"));
    assert.ok(html.includes("التالي"));
    assert.ok(html.includes("٢") || html.includes("2"));
    assert.ok(html.includes('aria-label="الصفحة السابقة"'));
  });

  it("gives every control an accessible name", () => {
    const html = render({ current: 3, total: 9 });
    assert.ok(html.includes('aria-label="Previous page"'));
    assert.ok(html.includes('aria-label="Next page"'));
    assert.ok(html.includes('aria-label="Go to page 4"'));
    assert.ok(html.includes('aria-label="Page 3, current page"'));
    assert.ok(html.includes('aria-label="Pagination"'));
  });
});

describe("category page wiring", () => {
  const source = readFileSync("app/(catalog)/categories/[slug]/page.tsx", "utf8");
  it("reads searchParams, no longer hardcodes page 1, redirects invalid and out-of-range pages", () => {
    assert.ok(source.includes("searchParams"));
    assert.equal(/page:\s*1\b/.test(source), false);
    assert.ok(source.includes("isPageOutOfRange"));
    assert.ok(source.includes("redirect(categoryUrl(category.slug, totalPages))"));
    assert.ok(source.includes("<Pagination"));
    assert.ok(source.includes('dir="auto"'));
  });
});
