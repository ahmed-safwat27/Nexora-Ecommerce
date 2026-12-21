import { createRequire } from "node:module";
const { chromium } = createRequire("/opt/npm-global/lib/node_modules/")("playwright");
const BASE = "https://localhost:3443";
const b = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome", args: ["--no-sandbox"] });
const ctx = await b.newContext({ ignoreHTTPSErrors: true }); const pg = await ctx.newPage();
await pg.goto(BASE + "/auth/signin", { waitUntil: "networkidle" });
await pg.fill('input[type="email"]', "admin@example.com"); await pg.fill('input[type="password"]', process.env.SEED_PASSWORD);
await Promise.all([pg.waitForURL((u) => !u.pathname.startsWith("/auth/signin")), pg.click('button[type="submit"]')]);
for (const p of ["/admin/customers", `/admin/support/${process.env.CONV}`]) {
  const r = await ctx.request.fetch(BASE + p + "?_rsc=qa9", { headers: { RSC: "1" }, maxRedirects: 2, failOnStatusCode: false });
  const t = await r.text();
  console.log("admin RSC", p.slice(0, 22), r.status(), r.headers()["content-type"], "bytes", t.length, "markers:", ["ZZMARKER", "ZZSUPPORT", "qa-bella@"].filter((m) => t.includes(m)).join(","));
}
await b.close();
