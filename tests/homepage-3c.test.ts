import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { translations } from "../lib/i18n";

const read = (f: string) => readFileSync(f, "utf8");
const homeFiles = [
  ...readdirSync("components/home").map((f) => `components/home/${f}`),
  "app/(home)/page.tsx",
  "app/(home)/loading.tsx",
];
const homeSource = homeFiles.map(read).join("\n");

describe("full-width layout composition", () => {
  const shell = read("components/shared/site-shell.tsx");
  const rootLayout = read("app/(root)/layout.tsx");
  const homeLayout = read("app/(home)/layout.tsx");

  it("the shared shell owns Header, main landmark, Footer and the cart-count seed, with no width constraint", () => {
    assert.match(shell, /<Header \/>/);
    assert.match(shell, /<main id="main-content" className="flex-1">/);
    assert.match(shell, /<Footer \/>/);
    assert.match(shell, /getCartItemCount\(\)/);
    assert.equal(/<Container|ui\/container/.test(shell), false);
  });
  it("(root) routes keep the existing constrained container", () => {
    assert.match(rootLayout, /<SiteShell>/);
    assert.match(rootLayout, /<Container className="py-6 sm:py-8 lg:py-10">/);
  });
  it("(home) layout is full width: same shell, no Container", () => {
    assert.match(homeLayout, /<SiteShell>/);
    assert.equal(/<Container|ui\/container/.test(homeLayout), false);
  });
  it("the homepage lives in (home) and is no longer inside the constrained group", () => {
    assert.ok(existsSync("app/(home)/page.tsx"));
    assert.equal(existsSync("app/(root)/page.tsx"), false);
  });
  it("layouts use no pathname/header sniffing", () => {
    for (const f of ["components/shared/site-shell.tsx", "app/(root)/layout.tsx", "app/(home)/layout.tsx"]) {
      assert.equal(/usePathname|next\/headers|x-pathname|pathname/.test(read(f)), false, f);
    }
  });
});

describe("homepage data and destinations are preserved", () => {
  const page = read("app/(home)/page.tsx");
  it("still reads the existing data sources and hardcodes none", () => {
    assert.match(page, /getActiveCategories\(\), getFeaturedProducts\(\), getLatestProducts\(\)/);
    assert.match(page, /featured\[0\] \?\? latest\[0\]/);
    assert.equal(/price:|slug: "|name: "/.test(homeSource), false);
  });
  it("keeps every existing destination", () => {
    for (const href of ['"/search"', '"/categories"', '"/search?sort=newest"', "`/categories/${category.slug}`", "`/product/${heroProduct.slug}`"]) {
      assert.ok(homeSource.includes(href), `missing ${href}`);
    }
  });
  it("keeps every existing section (hero, categories, featured, brand story, newest, CTA)", () => {
    for (const id of ["hero-heading", "category-heading", "featured-heading", "brand-heading", "newest-heading", "home-cta-heading"]) {
      assert.ok(homeSource.includes(`"${id}"`), `missing section ${id}`);
    }
  });
  it("restores the pre-3C featured counter: products.length + t.viewing, derived from real data", () => {
    assert.match(page, /\{featured\.length\} \{t\.viewing\}/);
    assert.equal(/Math\.random|viewers/.test(homeSource), false);
    assert.match(read("components/shared/product/product-list.tsx"), /\{products\.length\} \{t\.viewing\}/);
  });
  it("does not touch the global product card or list", () => {
    assert.match(page, /import ProductList from "@\/components\/shared\/product\/product-list"/);
  });
});

describe("accessibility structure", () => {
  it("has exactly one h1 and every labelledby id resolves to a heading id", () => {
    assert.equal((homeSource.match(/<h1 /g) ?? []).length, 1);
    const labelled = [...homeSource.matchAll(/(?:labelledBy|aria-labelledby)="([a-z-]+)"/g)].map((m) => m[1]);
    assert.ok(labelled.length >= 6);
    for (const id of new Set(labelled)) assert.ok(new RegExp(`\\bid="${id}"`).test(homeSource), `no heading with id ${id}`);
  });
  it("decorative shapes and icons are hidden from assistive tech", () => {
    for (const f of ["components/home/hero.tsx", "components/home/home-cta.tsx"]) {
      for (const m of read(f).matchAll(/<ArrowRightIcon([^>]*)\/>/g)) assert.match(m[1], /aria-hidden="true"/, f);
    }
  });
  it("the hero image has real alt text, stable dimensions and priority loading", () => {
    const hero = read("components/home/hero.tsx");
    assert.match(hero, /alt=\{heroProduct\.name\}/);
    assert.match(hero, /aspect-\[4\/5\]/);
    assert.match(hero, /\bfill\b/);
    assert.match(hero, /\bpriority\b/);
    assert.match(hero, /sizes="/);
  });
  it("adds no client components, animation libraries or external imagery", () => {
    assert.equal(/["']use client["']/.test(homeSource), false);
    assert.equal(/framer-motion|motion\/react|gsap|three|https?:\/\//.test(homeSource), false);
  });
});

describe("RTL / Arabic", () => {
  it("uses logical utilities only (no physical left/right)", () => {
    assert.equal(/\b(?:ml|mr|pl|pr|left|right)-\S|text-(?:left|right)\b|\b(?:-?)(?:inset-)?(?:l|r)-\d/.test(homeSource.replace(/rtl:-scale-x-100/g, "")), false);
  });
  it("every directional arrow mirrors in RTL", () => {
    for (const f of homeFiles) {
      for (const m of read(f).matchAll(/<Arrow(?:Right|UpRight)Icon([^>]*)\/>/g)) assert.match(m[1], /rtl:-scale-x-100/, `${f}: ${m[0]}`);
    }
  });
  it("display and heading line-heights are Arabic-aware tokens", () => {
    const css = read("app/asset/styles/globals.css");
    const util = read("app/asset/styles/utilities.css");
    assert.match(util, /line-height: var\(--leading-display\)/);
    const ar = css.slice(css.indexOf('html[lang="ar"] {'), css.indexOf("}", css.indexOf('html[lang="ar"] {')));
    assert.ok(Number(ar.match(/--leading-display:\s*([\d.]+)/)?.[1]) >= 1.25);
    assert.ok(Number(ar.match(/--leading-heading:\s*([\d.]+)/)?.[1]) >= 1.3);
  });
  it("every translation key used on the homepage exists in English and Arabic and is non-empty", () => {
    const keys = new Set([...homeSource.matchAll(/\bt\.([A-Za-z0-9]+)/g)].map((m) => m[1]));
    assert.ok(keys.size >= 25);
    for (const key of keys) for (const locale of ["en", "ar"] as const) {
      const value = (translations[locale] as Record<string, string>)[key];
      assert.ok(value && value.trim().length > 0, `${locale}.${key} missing`);
    }
  });
  it("Nexora stays Latin in homepage copy in both locales", () => {
    for (const key of ["heroBadge", "homeDescription"]) assert.match((translations.ar as Record<string, string>)[key], /Nexora/);
    assert.equal(/نيكسورا|نكسورا/.test(Object.values(translations.ar).join(" ")), false);
  });
});

describe("design-token discipline", () => {
  it("uses no hardcoded colors (hex, rgb/hsl literals or named Tailwind palette colors)", () => {
    assert.equal(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(|\b(?:bg|text|border|ring|from|to|via)-(?:red|blue|green|purple|orange|gray|zinc|slate|neutral|white|black)\b/.test(homeSource), false);
  });
  it("decorative tints stay within the 15% range the contrast tests cover", () => {
    for (const m of homeSource.matchAll(/color-mix\(in_oklab,var\(--[a-z-]+\)_(\d+)%/g)) assert.ok(Number(m[1]) <= 15, m[0]);
    for (const m of homeSource.matchAll(/\bbg-(?:primary|secondary|accent)\/(\d+)\b/g)) assert.ok(Number(m[1]) <= 15, m[0]);
  });
  it("respects reduced motion by using only CSS transitions the global rule neutralises", () => {
    assert.match(read("app/asset/styles/globals.css"), /prefers-reduced-motion:\s*reduce/);
    assert.equal(/\banimate-/.test(homeSource), false);
  });
});
