import { createRequire } from "node:module";
const { chromium } = createRequire("/opt/npm-global/lib/node_modules/")("playwright");
const BASE = "https://localhost:3443";
const b = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome", args: ["--no-sandbox"] });
const ctx = await b.newContext({ ignoreHTTPSErrors: true }); const pg = await ctx.newPage();
await pg.goto(BASE + "/auth/signin", { waitUntil: "networkidle" });
await pg.fill('input[type="email"]', "john@example.com"); await pg.fill('input[type="password"]', process.env.SEED_PASSWORD);
await Promise.all([pg.waitForURL((u) => !u.pathname.startsWith("/auth/signin")), pg.click('button[type="submit"]')]);
const kinds = { "order foreign": "/order/d8469aad-0069-4d9a-8bd6-b8e4188ef2cf", "order random": "/order/00000000-0000-4000-8000-000000000001", "order OWN": "/order/99e0967c-11ad-4307-8fd4-075d0587129d", "support foreign": `/account/support/${process.env.CONV}`, "support random": "/account/support/00000000-0000-4000-8000-000000000001" };
for (const [k, p] of Object.entries(kinds)) {
  let nf = 0, secret = 0, own = 0, st = new Set(); const N = 25;
  for (let i = 0; i < N; i++) { const r = await ctx.request.fetch(BASE + p); const t = await r.text(); st.add(r.status()); if (t.includes("NEXT_HTTP_ERROR_FALLBACK;404")) nf++; if (/ZZSECRET|ZZSUPPORT|ZZADMINREPLY|\+201099999999/.test(t)) secret++; if (/John own request|P8-/.test(t)) own++; }
  console.log(k.padEnd(16), "status", [...st].join("/"), `| 404-fallback marker ${nf}/${N} | foreign-secret ${secret}/${N} | own-content ${own}/${N}`);
}
await b.close();
