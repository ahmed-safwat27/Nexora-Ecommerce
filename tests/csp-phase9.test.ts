import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  NEXT_IMAGE_INLINE_STYLES,
  NEXT_IMAGE_STYLE_HASHES,
  applySecurityHeaders,
  contentSecurityPolicy,
} from "../lib/security-headers";

const root = join(__dirname, "..");
const directive = (policy: string, name: string) =>
  policy.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name} `)) ?? "";

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (["node_modules", ".next", ".git", "generated"].includes(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sources(full, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

describe("Phase 9 CSP: inline style attributes", () => {
  it("the allowed hashes are exactly the SHA-256 of the two documented next/image strings", () => {
    const expected = NEXT_IMAGE_INLINE_STYLES.map((s) => `'sha256-${createHash("sha256").update(s).digest("base64")}'`);
    assert.deepEqual([...NEXT_IMAGE_STYLE_HASHES], expected);
  });

  it("style-src-attr allows only those hashes, via unsafe-hashes, never unsafe-inline", () => {
    const attr = directive(contentSecurityPolicy("n"), "style-src-attr");
    assert.equal(attr, `style-src-attr 'unsafe-hashes' ${NEXT_IMAGE_STYLE_HASHES.join(" ")}`);
    assert.doesNotMatch(attr, /unsafe-inline|\*|https?:/);
  });

  it("style elements stay nonce-only and the policy still has no unsafe-inline or unsafe-eval in production", () => {
    const policy = contentSecurityPolicy("n");
    assert.doesNotMatch(policy, /unsafe-inline|unsafe-eval/);
    assert.equal(directive(policy, "style-src"), "style-src 'self' 'nonce-n' https://fonts.googleapis.com");
    assert.equal(directive(policy, "script-src"), "script-src 'self' 'nonce-n' 'strict-dynamic'");
  });

  it("a fresh nonce changes the policy but not the hash list", () => {
    assert.equal(directive(contentSecurityPolicy("a"), "style-src-attr"), directive(contentSecurityPolicy("b"), "style-src-attr"));
  });

  it("every response path applies the same policy and the full header set", () => {
    const h = new Headers();
    applySecurityHeaders(h, "n", "production");
    for (const name of ["content-security-policy", "strict-transport-security", "x-content-type-options", "x-frame-options", "referrer-policy", "permissions-policy"]) {
      assert.ok(h.get(name), `${name} missing`);
    }
    assert.match(h.get("content-security-policy")!, /frame-ancestors 'none'/);
    assert.match(h.get("content-security-policy")!, /upgrade-insecure-requests/);
  });
});

describe("Phase 9 CSP: application code stays compatible with the policy", () => {
  it("the root layout passes the proxy nonce to next-themes (inline script and transition <style>)", () => {
    const layout = readFileSync(join(root, "app/layout.tsx"), "utf8");
    assert.match(layout, /get\("x-nonce"\)/);
    assert.match(layout, /<ThemeProvider[\s\S]*nonce=\{nonce\}/);
  });

  it("the image wrappers set no inline style for object-fit (classes only, merged last)", () => {
    const image = readFileSync(join(root, "components/ui/image.tsx"), "utf8");
    assert.doesNotMatch(image, /style=\{\{\s*objectFit/);
    assert.equal((image.match(/OBJECT_FIT_CLASS\[objectFit\]\)/g) ?? []).length, 3);
  });

  it("zod is imported only through lib/zod.ts (browser jitless avoids the blocked Function() probe)", () => {
    const offenders = [...sources(join(root, "app")), ...sources(join(root, "components")), ...sources(join(root, "lib"))]
      .filter((f) => !f.endsWith(join("lib", "zod.ts")))
      .filter((f) => /from\s+["']zod["']/.test(readFileSync(f, "utf8")));
    assert.deepEqual(offenders, []);
    const wrapper = readFileSync(join(root, "lib/zod.ts"), "utf8");
    assert.match(wrapper, /typeof window !== "undefined"/);
    assert.match(wrapper, /z\.config\(\{ jitless: true \}\)/);
  });
});
