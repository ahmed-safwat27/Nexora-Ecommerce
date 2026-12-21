import { createRequire } from "node:module";
const require = createRequire("/opt/npm-global/lib/node_modules/");
const { chromium } = require("playwright");
const BASE = process.env.BASE || "https://localhost:3443";
const PASS = process.env.SEED_PASSWORD;
const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome", args: ["--no-sandbox"] });
const results = [];

async function visit(ctx, role, path) {
  const page = await ctx.newPage();
  const errs = [], perr = [];
  await page.addInitScript(() => { window.__csp = []; document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(`${e.violatedDirective}|${e.blockedURI}|${(e.sourceFile||"").replace(location.origin,"")}:${e.lineNumber}`)); });
  page.on("console", (m) => { if (m.type() === "error") errs.push(m.text().slice(0, 160)); });
  page.on("pageerror", (e) => perr.push(String(e).slice(0, 160)));
  let status = null, finalPath = null;
  try { const r = await page.goto(BASE + path, { waitUntil: "networkidle", timeout: 30000 }); status = r?.status(); await page.waitForTimeout(800); finalPath = new URL(page.url()).pathname; } catch (e) { perr.push("NAV " + String(e).slice(0, 100)); }
  const csp = await page.evaluate(() => window.__csp).catch(() => []);
  results.push({ role, path, status, finalPath, csp, errs, perr });
  await page.close();
}
async function login(email) {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const pg = await ctx.newPage();
  await pg.goto(BASE + "/auth/signin", { waitUntil: "networkidle" });
  await pg.fill('input[type="email"], input[name="email"]', email);
  await pg.fill('input[type="password"], input[name="password"]', PASS);
  await Promise.all([pg.waitForURL((u) => !u.pathname.startsWith("/auth/signin"), { timeout: 20000 }).catch(() => {}), pg.click('button[type="submit"]')]);
  console.error("login", email, "->", new URL(pg.url()).pathname);
  await pg.close(); return ctx;
}

const anon = await browser.newContext({ ignoreHTTPSErrors: true });
for (const p of ["/", "/categories", "/categories/clothing", "/search?q=mug", "/product/nexora-form-mug", "/cart", "/auth/signin", "/auth/signup", "/auth/error"]) await visit(anon, "anon", p);

const cust = await login("john@example.com");
{ // put an item in the cart so checkout renders
  const pg = await cust.newPage();
  await pg.goto(BASE + "/product/nexora-form-mug", { waitUntil: "networkidle" });
  const btn = pg.getByRole("button", { name: /add to cart/i }).first();
  console.error("add-to-cart button visible:", await btn.isVisible().catch(() => false));
  await btn.click({ timeout: 5000 }).catch((e) => console.error("add click failed", String(e).slice(0, 80)));
  await pg.waitForTimeout(1500); await pg.close();
}
for (const p of ["/account/orders", "/account/profile", "/account/addresses", "/account/notifications", "/account/support", "/account/support/new", "/cart", "/checkout", "/account/support/00000000-0000-4000-8000-000000000000"]) await visit(cust, "customer", p);

const admin = await login("admin@example.com");
for (const p of ["/admin", "/admin/products", "/admin/products/new", "/admin/categories", "/admin/coupons", "/admin/customers", "/admin/inventory", "/admin/orders", "/admin/payments", "/admin/payments/reconciliation", "/admin/notifications", "/admin/support"]) await visit(admin, "admin", p);
await visit(cust, "customer->admin", "/admin"); await visit(cust, "customer->admin", "/admin/support");
await browser.close();
let bad = 0;
for (const r of results) { const n = r.csp.length + r.errs.length + r.perr.length; if (n) bad++; console.log(`${n ? "!!" : "ok"} ${r.role.padEnd(15)} ${String(r.status).padEnd(4)} ${r.path}${r.finalPath && r.finalPath !== r.path.split("?")[0] ? " -> " + r.finalPath : ""}${n ? "  csp=" + r.csp.length + " err=" + r.errs.length + " pageerr=" + r.perr.length : ""}`); if (n) { for (const c of r.csp) console.log("     CSP", c); for (const e of r.errs) console.log("     ERR", e); for (const e of r.perr) console.log("     PE ", e); } }
console.log(`pages=${results.length} with-issues=${bad}`);
