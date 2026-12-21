import { createRequire } from "node:module";
import { createHash } from "node:crypto";
const { chromium } = createRequire("/opt/npm-global/lib/node_modules/")("playwright");
const BASE = "https://localhost:3443";
const b = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome", args: ["--no-sandbox"] });
const ctx = await b.newContext({ ignoreHTTPSErrors: true }); const pg = await ctx.newPage();
await pg.goto(BASE + "/auth/signin", { waitUntil: "networkidle" });
await pg.fill('input[type="email"]', "john@example.com"); await pg.fill('input[type="password"]', process.env.SEED_PASSWORD);
await Promise.all([pg.waitForURL((u) => !u.pathname.startsWith("/auth/signin")), pg.click('button[type="submit"]')]);
const norm = (t) => t.replace(/nonce="[^"]*"/g, "").replace(/nonce-[A-Za-z0-9+\/=_-]+/g, "").replace(/"b":"[^"]*"/g, "").replace(/\s+/g, " ");
const hash = (t) => createHash("sha256").update(norm(t)).digest("hex").slice(0, 12);
const sets = { order: ["d8469aad-0069-4d9a-8bd6-b8e4188ef2cf", "00000000-0000-4000-8000-000000000001", "not-a-uuid", "..%2F..%2Fetc"], support: [process.env.CONV, "00000000-0000-4000-8000-000000000001", "not-a-uuid"] };
for (const [kind, ids] of Object.entries(sets)) for (const id of ids) {
  const path = kind === "order" ? `/order/${id}` : `/account/support/${id}`;
  const r = await ctx.request.fetch(BASE + path, { maxRedirects: 0, failOnStatusCode: false }); const t = await r.text();
  const robots = (t.match(/<meta name="robots" content="([^"]*)"/) || [])[1];
  console.log(kind.padEnd(8), String(r.status()), "hash", hash(t), "len", norm(t).length, "robots:", robots, "| title:", (t.match(/<title>([^<]*)/) || [])[1], "|", id.slice(0, 14));
}
// the loading page streams first; show where the 404 marker lives
const r = await ctx.request.fetch(BASE + `/order/00000000-0000-4000-8000-000000000001`); const t = await r.text();
console.log("has NEXT_HTTP_ERROR_FALLBACK:", t.includes("NEXT_HTTP_ERROR_FALLBACK;404"), "| has 'This page could not be found'-like text:", /could not be found|not found/i.test(t));
await b.close();
