import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import { isPublicStorefrontPath } from "../lib/auth-utils";
import { translations } from "../lib/i18n";

/**
 * Competition-preview guards for the Nexora Intelligence "Coming Soon" surfaces (Track C).
 * They must stay inert (no API, no client code, no form), protected (sign-in / administrator), honest, and bilingual.
 */
const ROOT = join(__dirname, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const PAGES = ["app/(root)/account/intelligence/page.tsx", "app/(root)/admin/intelligence/page.tsx", "components/intelligence/coming-soon.tsx"];

function walk(dir: string): string[] {
  return readdirSync(join(ROOT, dir)).flatMap((name) => {
    const rel = join(dir, name);
    return statSync(join(ROOT, rel)).isDirectory() ? walk(rel) : [rel];
  });
}

describe("Coming Soon surfaces: inert", () => {
  it("are server components with no client state, form, fetch, action or API call", () => {
    for (const f of PAGES) {
      const src = read(f);
      assert.doesNotMatch(src, /^["']use client["']/m, f);
      assert.doesNotMatch(src, /\bfetch\(|<form|useState|useEffect|"use server"|dangerouslySetInnerHTML|\/api\//, f);
    }
  });

  it("add no API route: /api/ai contains exactly the AI-2.1 handlers", () => {
    const routes = walk("app/api/ai").map((f) => f.replace(/\\/g, "/")).sort();
    assert.deepEqual(routes, [
      "app/api/ai/[assistant]/chat/route.ts",
      "app/api/ai/[assistant]/conversations/[id]/route.ts",
      "app/api/ai/[assistant]/conversations/route.ts",
      "app/api/ai/public/chat/route.ts",
      "app/api/ai/public/session/route.ts",
    ]);
  });

  it("add no loading.tsx above a page that decides status (Phase 9 soft-404 rule)", () => {
    for (const dir of ["app/(root)/account/intelligence", "app/(root)/admin/intelligence"]) assert.deepEqual(readdirSync(join(ROOT, dir)), ["page.tsx"]);
  });
});

describe("Coming Soon surfaces: protected", () => {
  it("the administrator page calls requireAdminPage() before anything else", () => {
    const src = read("app/(root)/admin/intelligence/page.tsx");
    assert.ok(src.indexOf("await requireAdminPage()") > 0);
    assert.ok(src.indexOf("await requireAdminPage()") < src.indexOf("getTranslations(await getLocale())", src.indexOf("export default")));
  });

  it("the customer page requires a session and sits under /account (proxy and layout both require sign-in)", () => {
    const src = read("app/(root)/account/intelligence/page.tsx");
    assert.match(src, /if \(!session\?\.user\?\.id\) redirect\("\/auth\/signin/);
    for (const p of ["/account/intelligence", "/admin/intelligence"]) assert.equal(isPublicStorefrontPath(p), false, p);
  });

  it("the only links point at the two real, flag-gated assistant pages and are rendered only when the feature is enabled", () => {
    const hrefs = PAGES.flatMap((f) => [...read(f).matchAll(/href[:=]\s*["'{]+"?([^"'}]+)/g)].map((m) => m[1]));
    assert.deepEqual(hrefs.sort(), ["/account/assistant", "/admin/assistant", "available.href"].sort());
    assert.match(read("components/intelligence/coming-soon.tsx"), /available\.enabled \? <Link href=\{available\.href\}/);
  });
});

describe("Coming Soon surfaces: honest and bilingual", () => {
  const keys = Object.keys(translations.en).filter((k) => k.startsWith("aiSoon"));
  it("every aiSoon key exists in English and Arabic with non-empty, different text", () => {
    assert.ok(keys.length >= 30);
    for (const k of keys) {
      const en = (translations.en as Record<string, string>)[k];
      const ar = (translations.ar as Record<string, string>)[k];
      assert.ok(en.trim() && ar.trim(), k);
      if (k !== "aiSoonNav" && k !== "aiSoonEyebrow") assert.notEqual(en, ar, k);
    }
  });

  it("no copy promises a date, a price, a named provider or a live model", () => {
    for (const k of keys) {
      const en = (translations.en as Record<string, string>)[k];
      assert.doesNotMatch(en, /\b20\d\d\b|\$|EGP|OpenAI|Anthropic|Gemini|GPT|Claude|Q[1-4]\b/i, k);
    }
  });

  it("navigation entries exist and avoid the /assistant path (the anonymous assistant is not advertised)", () => {
    assert.match(read("components/admin/admin-nav.tsx"), /href: "\/admin\/intelligence"/);
    assert.match(read("app/(root)/account/layout.tsx"), /href="\/account\/intelligence"/);
    for (const f of ["components/admin/admin-nav.tsx", "app/(root)/account/layout.tsx"]) assert.doesNotMatch(read(f), /\/assistant/, f);
  });
});
