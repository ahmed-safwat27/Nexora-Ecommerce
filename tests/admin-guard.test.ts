import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, it } from "node:test";

const root = join(__dirname, "..");
const adminDir = join(root, "app", "(root)", "admin");

function pagesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return pagesUnder(full);
    return name === "page.tsx" ? [full] : [];
  });
}

// Next.js renders a page in parallel with its layout, so the role check in admin/layout.tsx
// does not stop a page from running its queries. Every admin page must authorize itself.
describe("admin pages authorize themselves (not only the layout)", () => {
  const pages = pagesUnder(adminDir);

  it("finds the admin pages", () => {
    assert.ok(pages.length >= 13, `expected at least 13 admin pages, found ${pages.length}`);
  });

  for (const page of pages) {
    it(`${relative(root, page).replaceAll("\\", "/")} calls requireAdminPage() or checks the role itself`, () => {
      const source = readFileSync(page, "utf8");
      const guarded = /await requireAdminPage\(\)/.test(source) || /isAdminRole\(/.test(source);
      assert.ok(guarded, "unguarded admin page");
      // The guard must run before any database access in the page component.
      const body = source.slice(source.indexOf("export default async function"));
      const guardAt = Math.min(...[body.search(/await requireAdminPage\(\)/), body.search(/isAdminRole\(/)].filter((n) => n >= 0));
      // The role lookup (`prisma.user.findUnique`) is part of the guard itself, not data access.
      const firstQuery = body.search(/prisma\.(?!user\.findUnique)/);
      assert.ok(firstQuery === -1 || guardAt < firstQuery, "guard must come before the first query");
    });
  }

  it("the layout keeps its own role check as defense in depth", () => {
    assert.match(readFileSync(join(adminDir, "layout.tsx"), "utf8"), /isAdminRole\(/);
  });

  it("every admin API route checks the role", () => {
    for (const file of ["app/api/admin/notifications/route.ts", "app/api/admin/products/images/route.ts", "app/api/support/admin/conversations/route.ts", "app/api/support/admin/conversations/[id]/route.ts"]) {
      assert.match(readFileSync(join(root, file), "utf8"), /isAdminRole\(|requireAdmin|role/, file);
    }
  });
});
