import { createRequire } from "node:module"; import fs from "node:fs";
const { chromium } = createRequire("/opt/npm-global/lib/node_modules/")("playwright");
const BASE = "https://localhost:3443", PASS = process.env.SEED_PASSWORD;
const AXE = fs.readFileSync("/tmp/axe/node_modules/axe-core/axe.min.js", "utf8");
const WIDTHS = [320, 360, 375, 768, 820, 1024, 1280, 1440];
const ROLE = process.env.ROLE;
const PAGES = { anon: ["/", "/categories", "/categories/clothing", "/search?q=mug", "/product/nexora-form-mug", "/cart", "/auth/signin", "/auth/signup"],
  customer: ["/account/profile", "/account/orders", "/account/addresses", "/account/notifications", "/account/support", "/account/support/new", "/account/support/68806486-cdca-4d48-9cac-11b7c959b120", "/checkout", "/order/99e0967c-11ad-4307-8fd4-075d0587129d"],
  admin: ["/admin", "/admin/products", "/admin/orders", "/admin/customers", "/admin/payments", "/admin/payments/reconciliation", "/admin/inventory", "/admin/categories", "/admin/support", "/admin/support/0555e418-3397-4f57-9948-5017b5a26fb4", "/admin/notifications"] }[ROLE];
const email = { customer: "john@example.com", admin: "admin@example.com" }[ROLE];
const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome", args: ["--no-sandbox"] });
const overflow = [], dirs = [], axeAgg = {};
for (const locale of ["en", "ar"]) {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 900 } });
  await ctx.addCookies([{ name: "locale", value: locale, url: BASE }]);
  if (email) { const p = await ctx.newPage(); await p.goto(BASE + "/auth/signin", { waitUntil: "networkidle" }); await p.fill('input[type="email"]', email); await p.fill('input[type="password"]', PASS); await Promise.all([p.waitForURL((u) => !u.pathname.startsWith("/auth/signin"), { timeout: 20000 }).catch(() => {}), p.click('button[type="submit"]')]); await p.close(); }
  for (const path of PAGES) {
    const page = await ctx.newPage();
    try { await page.setViewportSize({ width: 1280, height: 900 }); await page.goto(BASE + path, { waitUntil: "networkidle", timeout: 30000 }); await page.waitForTimeout(400); } catch (e) { overflow.push({ locale, path, error: String(e).slice(0, 80) }); await page.close(); continue; }
    const meta = await page.evaluate(() => ({ dir: document.documentElement.dir, lang: document.documentElement.lang }));
    dirs.push({ locale, path, ...meta });
    for (const w of WIDTHS) {
      await page.setViewportSize({ width: w, height: 900 }); await page.waitForTimeout(150);
      const r = await page.evaluate(() => { const iw = window.innerWidth; const sw = document.documentElement.scrollWidth; if (sw <= iw + 1) return null; const off = []; for (const el of document.body.querySelectorAll("*")) { const b = el.getBoundingClientRect(); if (b.width > 0 && (b.right > iw + 1 || b.left < -1)) { const cs = getComputedStyle(el); let p = el.parentElement, clipped = false; while (p && p !== document.body) { const o = getComputedStyle(p).overflowX; if (o !== "visible") { clipped = true; break; } p = p.parentElement; } if (!clipped && cs.position !== "fixed") off.push((el.tagName + (el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".") : "")).slice(0, 60)); } } return { sw, iw, off: [...new Set(off)].slice(0, 3) }; });
      if (r) overflow.push({ locale, path, w, ...r });
    }
    for (const w of [375, 1280]) {
      await page.setViewportSize({ width: w, height: 900 }); await page.waitForTimeout(150);
      await page.evaluate(AXE);
      const res = await page.evaluate(() => axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] } }));
      for (const v of res.violations) { const k = v.id; axeAgg[k] ??= { impact: v.impact, help: v.help.slice(0, 70), pages: new Set(), nodes: 0, sample: "" }; axeAgg[k].pages.add(`${locale}${path.split("?")[0].replace(/[0-9a-f-]{36}/, ":id")}@${w}`); axeAgg[k].nodes += v.nodes.length; if (!axeAgg[k].sample) axeAgg[k].sample = v.nodes[0].target.join(" ").slice(0, 90); }
    }
    await page.close();
  }
  await ctx.close();
}
await browser.close();
console.log(`## ${ROLE}: pages=${PAGES.length} x 2 locales x ${WIDTHS.length} widths`);
console.log("dir/lang ok:", dirs.every((d) => d.lang === d.locale && d.dir === (d.locale === "ar" ? "rtl" : "ltr")), `(${dirs.length} loads)`);
console.log("OVERFLOW findings:", overflow.length); for (const o of overflow.slice(0, 25)) console.log("  ", JSON.stringify(o));
console.log("AXE violations by rule:"); for (const [k, v] of Object.entries(axeAgg)) console.log(`  [${v.impact}] ${k}: ${v.nodes} nodes on ${[...v.pages].join(" ")} — ${v.help} | e.g. ${v.sample}`);
