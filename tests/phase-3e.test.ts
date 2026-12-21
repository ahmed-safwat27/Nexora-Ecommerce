import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ProductGridSkeleton, SearchPageSkeleton } from "../components/shared/catalog/catalog-skeleton";
import { getComboboxKeyResult } from "../lib/combobox-keys";
import { isolateLtr } from "../lib/format";
import { getTranslations } from "../lib/i18n";

const read = (path: string) => readFileSync(path, "utf8");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(tsx|ts)$/.test(name)) out.push(full);
  }
  return out;
}
const storefrontFiles = () =>
  [...walk("app"), ...walk("components")].filter((f) => !/[\\/](admin|generated)[\\/]|components[\\/]ui[\\/]sheet/.test(f) && !f.includes("auth"));

describe("3E.2 keyboard: header search combobox model", () => {
  it("ArrowDown/ArrowUp wrap through every option including 'view all'", () => {
    assert.equal(getComboboxKeyResult("ArrowDown", -1, 4, true).activeIndex, 0);
    assert.equal(getComboboxKeyResult("ArrowDown", 3, 4, true).activeIndex, 0);
    assert.equal(getComboboxKeyResult("ArrowUp", -1, 4, true).activeIndex, 3);
    assert.equal(getComboboxKeyResult("ArrowUp", 0, 4, true).activeIndex, 3);
    assert.equal(getComboboxKeyResult("ArrowUp", 2, 4, true).activeIndex, 1);
  });
  it("arrows only prevent default (caret movement) while the popup is open", () => {
    assert.equal(getComboboxKeyResult("ArrowDown", -1, 4, true).preventDefault, true);
    assert.equal(getComboboxKeyResult("ArrowDown", -1, 4, false).preventDefault, false);
    assert.equal(getComboboxKeyResult("ArrowDown", -1, 0, true).preventDefault, false);
  });
  it("Escape closes, clears the active option, and only swallows the key when open", () => {
    const open = getComboboxKeyResult("Escape", 2, 4, true);
    assert.deepEqual([open.activeIndex, open.close, open.preventDefault], [-1, true, true]);
    assert.equal(getComboboxKeyResult("Escape", -1, 4, false).preventDefault, false);
  });
  it("other keys leave the active option untouched", () => {
    assert.equal(getComboboxKeyResult("a", 2, 4, true).activeIndex, 2);
    assert.equal(getComboboxKeyResult("Tab", 2, 4, true).preventDefault, false);
  });
});

describe("3E.3 accessibility semantics (source level)", () => {
  const search = read("components/shared/header/header-search.tsx");
  it("combobox aria state derives from one 'expanded' value", () => {
    assert.ok(search.includes("const expanded = open && q.trim() !== \"\" && suggestions.length > 0"));
    assert.ok(search.includes("aria-expanded={expanded}"));
    assert.ok(search.includes("aria-controls={expanded ? listboxId : undefined}"));
    assert.ok(search.includes("{expanded ? ("));
  });
  it("listbox contains only options; 'view all' is an option, not a stray button", () => {
    const listbox = search.slice(search.indexOf('role="listbox"'));
    assert.equal((listbox.match(/<button/g) ?? []).length, (listbox.match(/role="option"/g) ?? []).length);
  });
  it("popup closes when focus leaves, and on touch/pen outside taps", () => {
    assert.ok(search.includes("onBlur="));
    assert.ok(search.includes('"pointerdown"'));
    assert.equal(search.includes('"mousedown"'), false);
  });
  it("suggestion count is announced via a polite status region (existing plural key)", () => {
    assert.ok(search.includes('role="status"') && search.includes("formatProductsFound"));
  });
  it("no role-less element relies on aria-label while aria-busy (ignored by assistive tech)", () => {
    const offenders = storefrontFiles().filter((f) => /aria-busy="true"[^>]*aria-label|aria-label[^>]*aria-busy="true"/.test(read(f)));
    assert.deepEqual(offenders, []);
  });
  it("skeleton fallbacks expose a status message and hide decorative blocks", () => {
    const grid = renderToStaticMarkup(createElement(ProductGridSkeleton, { label: "Loading products" }));
    assert.ok(grid.includes('aria-busy="true"') && grid.includes('role="status"') && grid.includes("Loading products") && grid.includes('aria-hidden="true"'));
    assert.ok(renderToStaticMarkup(createElement(SearchPageSkeleton, { label: "Loading catalog" })).includes('role="status"'));
  });
  it("skip link target exists in every layout that renders <main>", () => {
    assert.ok(read("app/layout.tsx").includes('href="#main-content"'));
    for (const f of ["components/shared/site-shell.tsx", "app/auth/layout.tsx"]) assert.ok(read(f).includes('<main id="main-content"'), f);
  });
  it("no nested <main> from the auth loading fallback", () => {
    assert.equal(read("app/auth/loading.tsx").includes("<main"), false);
  });
  it("category page has an h2 between the h1 and product-card h3 headings, in both languages", () => {
    assert.ok(read("app/(catalog)/categories/[slug]/page.tsx").includes('<h2 className="sr-only">{t.productsHeading}</h2>'));
    assert.equal(getTranslations("en").productsHeading, "Products");
    assert.ok(getTranslations("ar").productsHeading);
  });
  it("account link accessible name contains its visible text (label-in-name)", () => {
    const user = read("components/shared/header/user-button.tsx");
    assert.ok(user.includes("aria-label={`${t.myAccount}: ${displayName}`}"));
  });
  it("error toasts are announced assertively; add-to-cart uses the shared loading state", () => {
    const add = read("components/shared/product/add-to-cart.tsx");
    assert.equal((add.match(/type: "error", priority: "high"/g) ?? []).length, 2);
    assert.ok(add.includes('loading={state === "adding"}'));
  });
  it("reduced-motion preference is honoured globally", () => {
    assert.ok(read("app/asset/styles/globals.css").includes("prefers-reduced-motion"));
  });
});

describe("3E.2 touch targets measurable from CSS/source", () => {
  it("the shared touch target token is 44px (2.75rem)", () => {
    assert.match(read("app/asset/styles/globals.css"), /--touch-target:\s*2\.75rem/);
  });
  it("Button default/sm/icon sizes grow to the token on coarse pointers", () => {
    const button = read("components/ui/button.tsx");
    for (const size of [/default:\s*\n?\s*"[^"]*pointer-coarse:h-\(--touch-target\)/, /sm:\s*"[^"]*pointer-coarse:h-\(--touch-target\)/, /icon:\s*"[^"]*pointer-coarse:size-\(--touch-target\)/, /"icon-sm":\s*\n?\s*"[^"]*pointer-coarse:size-\(--touch-target\)/]) {
      assert.match(button, size);
    }
  });
  it("Input and Select grow on coarse pointers", () => {
    for (const f of ["components/ui/input.tsx", "components/ui/select.tsx"]) assert.ok(read(f).includes("pointer-coarse:h-(--touch-target)"), f);
  });
  it("suggestion rows are at least 44px tall", () => {
    assert.equal((read("components/shared/header/header-search.tsx").match(/min-h-11/g) ?? []).length, 2);
  });
  it("product card category link enlarges its hit area without shifting layout (negative margin mirrors padding)", () => {
    const card = read("components/shared/product/product-card.tsx");
    assert.ok(card.includes("-my-1 w-fit py-1") && card.includes("pointer-coarse:-my-2.5 pointer-coarse:py-2.5"));
  });
});

describe("3E.1 responsive invariants", () => {
  it("catalog filter row does not squeeze the text input at md", () => {
    const f = read("components/shared/catalog/catalog-search.tsx");
    assert.ok(f.includes("md:grid-cols-2 lg:grid-cols-[1fr_12rem_13rem_auto]"));
    assert.ok(f.includes("md:col-span-2 lg:col-span-1"));
    assert.equal(f.includes('md:grid-cols-[1fr_12rem_13rem_auto]'), false);
  });
  it("header: logo can shrink on narrow phones; utilities never shrink; search yields space", () => {
    const header = read("components/shared/header/index.tsx");
    assert.ok(header.includes("min-w-0 shrink") && header.includes("max-w-full"));
    assert.ok(read("components/shared/header/menu.tsx").includes('"ms-auto flex shrink-0'));
    assert.ok(read("components/shared/header/header-search.tsx").includes("min-w-0 max-w-md"));
  });
  it("toolbar account control is compact between lg and xl (drawer keeps the full version)", () => {
    const menu = read("components/shared/header/menu.tsx");
    assert.ok(menu.includes("<UserButton compact />"));
    const user = read("components/shared/header/user-button.tsx");
    assert.equal((user.match(/compact && "max-xl:hidden"/g) ?? []).length, 2);
    assert.ok(menu.match(/<UserButton \/>/), "drawer renders the full UserButton");
  });
  it("product grids keep their column ladder", () => {
    assert.ok(read("components/shared/catalog/catalog-skeleton.tsx").includes("grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4"));
  });
});

describe("3E.4 RTL/LTR consistency", () => {
  it("isolateLtr wraps values in LRI/PDI so SKUs and emails keep their order in Arabic text", () => {
    assert.equal(isolateLtr("ABC-123"), "\u2066ABC-123\u2069");
  });
  it("SKUs render inside <bdi dir=\"ltr\"> on every customer surface", () => {
    for (const f of ["components/shared/product/add-to-cart.tsx", "app/(root)/cart/page.tsx", "components/checkout/checkout-form.tsx", "app/(root)/order/[id]/page.tsx"]) {
      assert.ok(/<bdi dir="ltr">\{(item|variant)\.sku\}<\/bdi>/.test(read(f)), f);
    }
  });
  it("profile email is isolated as LTR", () => {
    assert.ok(read("app/(root)/account/profile/page.tsx").includes("isolateLtr(user.email)"));
  });
  it("merchant-provided names stay dir=\"auto\"", () => {
    assert.ok(read("components/shared/product/product-card.tsx").includes('dir="auto"'));
    assert.ok(read("components/shared/header/header-search.tsx").includes('dir="auto"'));
  });
  it("the storefront uses logical properties: no physical margin/padding/position/text-align/border/radius utilities", () => {
    const physical = /(^|[\s"'`:])-?(ml|mr|pl|pr)-[\d\[(]|(^|[\s"'`:])(left|right)-[\d\[(]|\btext-(left|right)\b|\bborder-[lr](\s|"|'|-)|\brounded-[lr]-|\brounded-(tl|tr|bl|br)-|\bspace-x-|\bfloat-(left|right)\b/;
    const offenders: string[] = [];
    for (const file of storefrontFiles()) {
      read(file).split(/\r?\n/).forEach((line, i) => { if (physical.test(line)) offenders.push(`${file}:${i + 1}`); });
    }
    assert.deepEqual(offenders, []);
  });
  it("directional icons that are mirrored also mirror their hover nudge", () => {
    const categories = read("app/(root)/categories/page.tsx");
    assert.ok(categories.includes("rtl:rotate-180 rtl:group-hover:-translate-x-1"));
  });
});
