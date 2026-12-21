// Phase 9 / B1: a `loading.tsx` is a Suspense boundary around everything below it. Once its fallback has streamed, the
// response is already "200" and a later notFound() / redirect() can only become a client-side 404 view or a meta refresh.
// This guard keeps real HTTP 404s and redirects for every page that makes such a decision.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { describe, it } from "node:test";

const root = join(__dirname, "..");
const appDir = join(root, "app");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const rel = (f: string) => relative(root, f).split(sep).join("/");
const ADMIN = "app/(root)/admin/";

// Pages (and their layouts) that decide 404 / redirect.
const decidingFiles = walk(appDir).filter((f) => /(page|layout)\.tsx$/.test(f) && /\b(notFound|redirect|permanentRedirect)\(/.test(readFileSync(f, "utf8")));

describe("Phase 9 B1: loading boundaries must not sit above a 404/redirect decision", () => {
  it("finds the deciding pages (sanity)", () => {
    assert.ok(decidingFiles.length >= 15, `found ${decidingFiles.length}`);
  });

  for (const file of decidingFiles.filter((f) => !rel(f).startsWith(ADMIN))) {
    it(`${rel(file)}: no loading.tsx in its directory or any ancestor`, () => {
      const offenders: string[] = [];
      // A page is wrapped by loading.tsx in its own directory and in every ancestor directory. A layout is wrapped only by
      // ancestors' (its own loading.tsx sits INSIDE the layout).
      const own = /layout\.tsx$/.test(file);
      let dir = dirname(file);
      if (own) dir = dirname(dir);
      for (; dir.startsWith(appDir); dir = dirname(dir)) {
        if (existsSync(join(dir, "loading.tsx"))) offenders.push(rel(join(dir, "loading.tsx")));
        if (dir === appDir) break;
      }
      assert.deepEqual(offenders, []);
    });
  }

  it("the two boundaries removed in Phase 9 stay removed", () => {
    for (const f of ["app/loading.tsx", "app/(root)/loading.tsx", "app/(root)/product/[slug]/loading.tsx"]) {
      assert.equal(existsSync(join(root, f)), false, `${f} must not exist`);
    }
  });

  it("admin routes keep their skeletons (documented exception): the admin layout gate runs OUTSIDE them, so non-admins still get a real 404", () => {
    const layout = readFileSync(join(appDir, "(root)/admin/layout.tsx"), "utf8");
    assert.match(layout, /notFound\(\)/);
    assert.equal(existsSync(join(appDir, "(root)/admin/layout.tsx")), true);
    // the admin layout must not sit below an admin-level loading boundary: its own loading.tsx is inside it.
    assert.equal(existsSync(join(appDir, "(root)/loading.tsx")), false);
  });
});
