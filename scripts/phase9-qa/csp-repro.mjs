import { createRequire } from "node:module";
const require = createRequire("/opt/npm-global/lib/node_modules/");
const { chromium } = require("playwright");

const BASE = process.env.BASE || "http://localhost:3100";
const PASS = process.env.SEED_PASSWORD;
const pages = (process.env.PAGES || "/,/categories,/search,/cart,/auth/signin,/auth/signup").split(",");

const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome", args: ["--no-sandbox"] });

async function collect(context, path) {
  const page = await context.newPage();
  const consoleMsgs = [];
  await page.addInitScript(() => {
    window.__csp = [];
    document.addEventListener("securitypolicyviolation", (e) => {
      window.__csp.push({ directive: e.violatedDirective, effective: e.effectiveDirective, blocked: e.blockedURI, source: e.sourceFile, line: e.lineNumber, col: e.columnNumber, sample: (e.sample || "").slice(0, 160), disposition: e.disposition });
    });
  });
  page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") consoleMsgs.push({ type: m.type(), text: m.text().slice(0, 300), loc: m.location()?.url?.slice(0, 120) }); });
  const resp = await page.goto(BASE + path, { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  const v = await page.evaluate(() => window.__csp);
  const status = resp?.status();
  const csp = resp?.headers()["content-security-policy"] ?? null;
  await page.close();
  return { path, status, violations: v, consoleMsgs, cspPresent: !!csp };
}

const out = [];
const anon = await browser.newContext();
for (const p of pages) out.push(await collect(anon, p));

if (process.env.LOGIN) {
  const [email, role] = process.env.LOGIN.split(":");
  const ctx = await browser.newContext();
  const pg = await ctx.newPage();
  await pg.goto(BASE + "/auth/signin", { waitUntil: "networkidle" });
  await pg.fill('input[type="email"], input[name="email"]', email);
  await pg.fill('input[type="password"], input[name="password"]', PASS);
  await Promise.all([pg.waitForURL((u) => !u.pathname.startsWith("/auth/signin"), { timeout: 20000 }).catch(() => {}), pg.click('button[type="submit"]')]);
  console.log("logged in as", role, "-> at", new URL(pg.url()).pathname);
  await pg.close();
  for (const p of (process.env.AUTH_PAGES || "").split(",").filter(Boolean)) out.push(await collect(ctx, p));
}
await browser.close();
console.log(JSON.stringify(out, null, 1));
