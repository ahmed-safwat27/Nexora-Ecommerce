import { createRequire } from "node:module";
const { chromium } = createRequire("/opt/npm-global/lib/node_modules/")("playwright");
const BASE = "https://localhost:3443";
const b = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome", args: ["--no-sandbox"] });
const ctx = await b.newContext({ ignoreHTTPSErrors: true }); const pg = await ctx.newPage();
await pg.goto(BASE + "/auth/signin", { waitUntil: "networkidle" });
await pg.fill('input[type="email"]', "john@example.com"); await pg.fill('input[type="password"]', process.env.SEED_PASSWORD);
await Promise.all([pg.waitForURL((u) => !u.pathname.startsWith("/auth/signin")), pg.click('button[type="submit"]')]);
for (const p of ["/admin", "/admin/support", "/admin/orders", "/admin/orders/00000000-0000-4000-8000-000000000001", "/account/orders", "/cart", "/search?q=x", "/categories", "/account/support"]) { const r = await ctx.request.fetch(BASE + p, { maxRedirects: 0, failOnStatusCode: false }); console.log("customer", p.padEnd(55), r.status()); }
await b.close();
