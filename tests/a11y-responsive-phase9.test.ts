// Phase 9 / J: structural guards for two defects found by the real-browser sweep (docs/phase9-browser-qa.md).
// They complement, and do not replace, the browser run: they stop the exact patterns from coming back.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, it } from "node:test";

const root = join(__dirname, "..");
const read = (f: string) => readFileSync(join(root, f), "utf8");
function tsx(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const full = join(dir, n);
    if (statSync(full).isDirectory()) tsx(full, out);
    else if (n.endsWith(".tsx")) out.push(full);
  }
  return out;
}
const files = [...tsx(join(root, "app")), ...tsx(join(root, "components"))];

describe("Phase 9 accessibility: list semantics", () => {
  it("no <ol>/<ul> carries a role attribute that replaces its list semantics (axe `listitem`, WCAG 1.3.1)", () => {
    const offenders: string[] = [];
    for (const f of files) {
      for (const m of readFileSync(f, "utf8").matchAll(/<(ol|ul)\b[^>]*\brole=["'{]([^"'}]*)/g)) {
        if (!/^(list|menu|menubar|tablist|listbox|radiogroup|tree)$/.test(m[2])) offenders.push(`${relative(root, f).split(sep).join("/")}: <${m[1]} role="${m[2]}">`);
      }
    }
    assert.deepEqual(offenders, []);
  });

  it("the support thread announces new messages through a wrapper that contains a real <ol>", () => {
    const src = read("components/support/support-thread.tsx");
    assert.match(src, /<div role="log" aria-live="polite" aria-relevant="additions">\s*<ol className=/);
  });
});

describe("Phase 9 responsive: grids that switch to columns at lg start from a shrinkable single column", () => {
  // `grid` alone is an AUTO column: it grows to its content's max-content and overflowed the 343px content box at 375px
  // (checkout scrollWidth 391). `grid-cols-1` is minmax(0,1fr) and can shrink.
  for (const f of ["components/checkout/checkout-form.tsx", "app/(root)/cart/page.tsx"]) {
    it(`${f}: the lg:grid-cols-3 layout has grid-cols-1 as its base`, () => {
      const src = read(f);
      assert.match(src, /className="grid grid-cols-1 gap-8 lg:grid-cols-3"/);
      assert.doesNotMatch(src, /className="grid gap-8 lg:grid-cols-3"/);
    });
  }
});

describe("Phase 9 accessibility: admin filters and scroll regions", () => {
  it("every <select> in the admin pages has an accessible name (axe `select-name`, WCAG 4.1.2)", () => {
    const offenders: string[] = [];
    for (const f of files.filter((x) => relative(root, x).split(sep).join("/").startsWith("app/(root)/admin/"))) {
      for (const m of readFileSync(f, "utf8").matchAll(/<[Ss]elect\b[^>]*>/g)) {
        if (!/aria-label=|aria-labelledby=|\bid=/.test(m[0])) offenders.push(`${relative(root, f).split(sep).join("/")}: ${m[0].slice(0, 70)}`);
      }
    }
    assert.deepEqual(offenders, []);
  });

  it("every horizontally scrollable admin table wrapper is keyboard-reachable (axe `scrollable-region-focusable`, WCAG 2.1.1)", () => {
    const offenders: string[] = [];
    for (const f of files.filter((x) => relative(root, x).split(sep).join("/").startsWith("app/(root)/admin/"))) {
      for (const m of readFileSync(f, "utf8").matchAll(/<div className="[^"]*overflow-x-auto[^"]*rounded-xl[^"]*"[^>]*>/g)) {
        if (!/tabIndex=\{0\}/.test(m[0])) offenders.push(`${relative(root, f).split(sep).join("/")}: ${m[0].slice(0, 80)}`);
      }
    }
    assert.deepEqual(offenders, []);
  });

  it("the reconciliation filter grid starts from a shrinkable column (no 320-375px overflow)", () => {
    assert.match(read("app/(root)/admin/payments/reconciliation/page.tsx"), /className="mt-5 grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-6" role="search"/);
  });

  it("the new filter labels exist in both languages", () => {
    const en = read("lib/i18n-dictionaries/en.ts"), ar = read("lib/i18n-dictionaries/ar.ts");
    for (const k of ["adminFilterStatus", "adminFilterOrderStatus", "adminFilterCategory", "adminFilterAvailability", "adminFilterSort", "adminFilterPaymentStatus", "adminFilterPeriod"]) {
      assert.match(en, new RegExp(`\\b${k}: "`), `en ${k}`);
      assert.match(ar, new RegExp(`\\b${k}: "`), `ar ${k}`);
    }
  });
});
