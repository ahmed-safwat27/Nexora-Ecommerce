import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

/**
 * WCAG 2.2 contrast checks computed from the ACTUAL token values in
 * app/asset/styles/globals.css (nothing is hardcoded here). Ratios are
 * compared unrounded: 4.499 fails a 4.5 requirement.
 *
 * Intentionally exempt (WCAG 1.4.3 / 1.4.11 exceptions), not tested:
 *  - Disabled controls (opacity-50) and inactive placeholder chrome.
 *  - Decorative shapes: home category circles, the NX tile, hero overlays.
 *  - Borders that only separate regions (--border, --footer-border); the
 *    controls inside them carry their own tested indicators.
 *  - The Sheet scrim (bg-black/10), which is not a UI component boundary.
 *  - Text inside user-supplied product photography.
 */

const css = readFileSync("app/asset/styles/globals.css", "utf8");

function block(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  assert.ok(start >= 0, `missing ${selector} block`);
  return css.slice(start, css.indexOf("\n}", start));
}
function parse(src: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of src.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

const rootTokens = parse(block(":root"));
const lightTokens = { ...rootTokens, ...parse(block(".light")) };
const themes = { dark: rootTokens, light: lightTokens } as const;

type Rgb = [number, number, number];

function resolve(tokens: Record<string, string>, name: string, depth = 0): Rgb {
  assert.ok(depth < 6, `token cycle at --${name}`);
  const raw = tokens[name];
  assert.ok(raw, `token --${name} is not defined`);
  const ref = raw.match(/^var\(--([a-z0-9-]+)\)$/);
  if (ref) return resolve(tokens, ref[1], depth + 1);
  const hex = raw.match(/^#([0-9a-f]{6})$/i);
  assert.ok(hex, `--${name} must be a 6-digit hex or var(): got "${raw}"`);
  return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16) / 255) as Rgb;
}
function luminance([r, g, b]: Rgb): number {
  const f = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}
function ratio(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
const over = (fg: Rgb, bg: Rgb, alpha: number): Rgb =>
  fg.map((c, i) => c * alpha + bg[i] * (1 - alpha)) as Rgb;

const SURFACES = ["background", "surface", "surface-elevated", "muted", "surface-2"];
const TEXT_ROLES = [
  "foreground", "foreground-secondary", "muted-foreground",
  "primary-text", "secondary-text", "accent-text",
  "success-text", "warning-text", "destructive-text", "info-text",
];
const STATUS = ["success", "warning", "destructive", "info"];
const FILLS = ["primary", "secondary", "accent", "destructive", "success", "warning", "info"];

for (const [theme, tokens] of Object.entries(themes)) {
  describe(`contrast (${theme} theme)`, () => {
    it("text roles reach 4.5:1 on every surface", () => {
      for (const role of TEXT_ROLES) for (const surface of SURFACES) {
        const r = ratio(resolve(tokens, role), resolve(tokens, surface));
        assert.ok(r >= 4.5, `--${role} on --${surface}: ${r.toFixed(3)}:1 < 4.5`);
      }
    });

    it("status and brand text stays readable on its own 10% and 15% tint", () => {
      for (const role of [...STATUS, "primary", "secondary", "accent"]) for (const surface of SURFACES) for (const alpha of [0.1, 0.15]) {
        const fill = resolve(tokens, role);
        const bg = over(fill, resolve(tokens, surface), alpha);
        const r = ratio(resolve(tokens, `${role}-text`), bg);
        assert.ok(r >= 4.5, `--${role}-text on ${alpha * 100}% ${role} over --${surface}: ${r.toFixed(3)}:1 < 4.5`);
      }
    });

    it("fills and their *-foreground text reach 4.5:1", () => {
      for (const fill of FILLS) {
        const r = ratio(resolve(tokens, `${fill}-foreground`), resolve(tokens, fill));
        assert.ok(r >= 4.5, `--${fill}-foreground on --${fill}: ${r.toFixed(3)}:1 < 4.5`);
      }
      for (const [bg, fg] of [["card", "card-foreground"], ["popover", "popover-foreground"], ["muted", "foreground"], ["background", "foreground"]]) {
        const r = ratio(resolve(tokens, fg), resolve(tokens, bg));
        assert.ok(r >= 4.5, `--${fg} on --${bg}: ${r.toFixed(3)}:1 < 4.5`);
      }
    });

    it("default button hover (primary at 80%) keeps 4.5:1 text", () => {
      for (const surface of SURFACES) {
        const hover = over(resolve(tokens, "primary"), resolve(tokens, surface), 0.8);
        const r = ratio(resolve(tokens, "primary-foreground"), hover);
        assert.ok(r >= 4.5, `primary-foreground on primary/80 over --${surface}: ${r.toFixed(3)}:1 < 4.5`);
      }
    });

    it("input placeholder (muted-foreground, full opacity) keeps 4.5:1 on background", () => {
      const r = ratio(resolve(tokens, "muted-foreground"), resolve(tokens, "background"));
      for (const f of ["components/ui/input.tsx", "components/ui/textarea.tsx"]) {
        assert.equal(/placeholder:text-muted-foreground\//.test(readFileSync(f, "utf8")), false, `${f} dims the placeholder`);
      }
      assert.ok(r >= 4.5, `placeholder: ${r.toFixed(3)}:1 < 4.5`);
    });

    it("focus indicator reaches 3:1 on every surface and --ring follows it", () => {
      assert.equal(tokens["ring"], "var(--focus-ring)");
      for (const surface of SURFACES) {
        const r = ratio(resolve(tokens, "focus-ring"), resolve(tokens, surface));
        assert.ok(r >= 3, `--focus-ring on --${surface}: ${r.toFixed(3)}:1 < 3`);
      }
    });

    it("brand primary used for icons/graphics reaches 3:1 on background and surface", () => {
      for (const surface of ["background", "surface"]) {
        const r = ratio(resolve(tokens, "primary"), resolve(tokens, surface));
        assert.ok(r >= 3, `--primary on --${surface}: ${r.toFixed(3)}:1 < 3`);
      }
    });

    it("footer text roles reach 4.5:1 and footer focus 3:1 on both footer bands", () => {
      for (const band of ["footer", "footer-bottom"]) {
        for (const role of ["footer-foreground", "footer-muted", "footer-link", "footer-link-hover"]) {
          const r = ratio(resolve(tokens, role), resolve(tokens, band));
          assert.ok(r >= 4.5, `--${role} on --${band}: ${r.toFixed(3)}:1 < 4.5`);
        }
        const ring = ratio(resolve(tokens, "footer-ring"), resolve(tokens, band));
        assert.ok(ring >= 3, `--footer-ring on --${band}: ${ring.toFixed(3)}:1 < 3`);
      }
    });
  });
}

describe("semantic token structure", () => {
  it("footer tokens are defined once and not overridden by the light theme", () => {
    assert.equal(/--footer[a-z-]*:/.test(block(".light")), false);
    for (const t of ["footer", "footer-bottom", "footer-foreground", "footer-muted", "footer-link", "footer-link-hover", "footer-border", "footer-ring"]) {
      assert.ok(rootTokens[t], `--${t} missing`);
      assert.match(css, new RegExp(`--color-${t}:\\s*var\\(--${t}\\)`));
    }
  });

  it("every *-text and *-foreground role is mapped into the Tailwind theme", () => {
    for (const t of [...TEXT_ROLES.filter((r) => r !== "foreground" && r !== "muted-foreground"), "success-foreground", "warning-foreground", "info-foreground", "destructive-foreground", "info", "surface", "surface-elevated", "focus-ring"]) {
      assert.match(css, new RegExp(`--color-${t}:\\s*var\\(--${t}\\)`), `--color-${t} not mapped`);
    }
  });

  it("brand fills are not touched by the text-role system", () => {
    assert.equal(rootTokens["primary"], "#8a2be2");
    assert.equal(rootTokens["secondary"], "#00bfff");
    assert.equal(rootTokens["accent"], "#ff8c00");
  });

  it("storefront code uses no hardcoded hex or palette-color utilities", () => {
    const sources = ["components/footer.tsx", "components/shared/product/product-rating.tsx", "components/account/profile-form.tsx", "components/ui/badge.tsx"];
    for (const file of sources) {
      const src = readFileSync(file, "utf8");
      assert.equal(/#[0-9a-fA-F]{3,8}\b|\b(?:text|bg|border|fill)-(?:zinc|amber|emerald|white|black)\b/.test(src), false, `${file} has a hardcoded color`);
    }
  });
});

describe("typography wiring", () => {
  const themeInline = css.slice(css.indexOf("@theme inline {"), css.indexOf("\n}", css.indexOf("@theme inline {")));
  const themePlain = css.slice(css.indexOf("@theme {"), css.indexOf("\n}", css.indexOf("@theme {")));

  it("font families are declared outside `@theme inline` so the Arabic override can reach them", () => {
    assert.equal(/--font-/.test(themeInline), false);
    assert.match(themePlain, /--font-sans:\s*var\(--font-body\)/);
    assert.match(themePlain, /--font-heading:\s*var\(--font-display\)/);
    assert.match(themePlain, /--font-mono:\s*var\(--font-technical\)/);
  });

  it("html[lang=ar] swaps body and display roles to the self-hosted Noto Sans Arabic variable", () => {
    const ar = block('html[lang="ar"]');
    assert.match(ar, /--font-body:\s*var\(--font-noto-arabic\)/);
    assert.match(ar, /--font-display:\s*var\(--font-noto-arabic\)/);
    const layout = readFileSync("app/layout.tsx", "utf8");
    assert.match(layout, /variable:\s*"--font-noto-arabic"/);
    assert.ok(existsSync("app/fonts/NotoSansArabic-arabic-variable.woff2"));
  });

  it("Latin roles fall back to the system stack until licensed fonts are added", () => {
    assert.match(rootTokens["font-body"], /^var\(--font-work-sans,\s*ui-sans-serif, system-ui, sans-serif\)$/);
    assert.match(rootTokens["font-display"], /^var\(--font-fraunces,/);
    assert.match(rootTokens["font-technical"], /^var\(--font-plex-mono,/);
  });

  it("Arabic text is protected from letter-spacing", () => {
    assert.match(css, /html\[lang="ar"\] \[class\*="tracking-"\]:not\(:lang\(en\)\)\s*\{\s*letter-spacing:\s*normal;/);
    assert.match(block('html[lang="ar"]'), /--tracking-eyebrow:\s*0em/);
    assert.match(block('html[lang="ar"]'), /--tracking-display:\s*0em/);
  });
});
