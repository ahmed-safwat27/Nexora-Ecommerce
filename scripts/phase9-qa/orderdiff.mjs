import { createRequire } from "node:module";
import fs from "node:fs";
const { chromium } = createRequire("/opt/npm-global/lib/node_modules/")("playwright");
const BASE = "https://localhost:3443";
const b = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome", args: ["--no-sandbox"] });
const ctx = await b.newContext({ ignoreHTTPSErrors: true }); const pg = await ctx.newPage();
await pg.goto(BASE + "/auth/signin", { waitUntil: "networkidle" });
await pg.fill('input[type="email"]', "john@example.com"); await pg.fill('input[type="password"]', process.env.SEED_PASSWORD);
await Promise.all([pg.waitForURL((u) => !u.pathname.startsWith("/auth/signin")), pg.click('button[type="submit"]')]);
const F = "d8469aad-0069-4d9a-8bd6-b8e4188ef2cf", R = "00000000-0000-4000-8000-000000000001";
for (const [n, id] of [["foreign", F], ["random", R], ["foreign2", F], ["random2", R]]) {
  const r = await ctx.request.fetch(BASE + `/order/${id}`); let t = await r.text();
  t = t.split(id).join("<ID>").replace(/nonce="[^"]*"/g, 'nonce=""').replace(/"[A-Za-z0-9+\/=_-]{40,}"/g, '"<TOK>"');
  fs.writeFileSync(`/tmp/ord_${n}.html`, t.replace(/></g, ">\n<").replace(/\\n/g, "\n"));
  console.log(n, t.length);
}
await b.close();
