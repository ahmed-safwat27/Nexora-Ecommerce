import { createRequire } from "node:module";
const { chromium } = createRequire("/opt/npm-global/lib/node_modules/")("playwright");
const BASE = "https://localhost:3443";
const b = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome", args: ["--no-sandbox"] });
async function login(email, cb = "") {
  const ctx = await b.newContext({ ignoreHTTPSErrors: true }); const p = await ctx.newPage();
  await p.goto(BASE + "/auth/signin" + cb, { waitUntil: "networkidle" }); await p.fill('input[type="email"]', email); await p.fill('input[type="password"]', process.env.SEED_PASSWORD);
  await Promise.all([p.waitForURL((u) => !u.pathname.startsWith("/auth/signin"), { timeout: 20000 }).catch(() => {}), p.click('button[type="submit"]')]);
  const where = p.url(); await p.close(); return { ctx, where };
}
const { ctx: john } = await login("john@example.com");
console.log("== cookies after login");
for (const c of await john.cookies()) console.log(`  ${c.name.padEnd(30)} httpOnly=${c.httpOnly} secure=${c.secure} sameSite=${c.sameSite} path=${c.path} expires=${c.expires > 0 ? Math.round((c.expires - Date.now() / 1000) / 86400) + "d" : "session"}`);
const { ctx: admin } = await login("admin@example.com");
console.log("== admin image upload route (POST)");
const post = async (ctx, who, headers, data, path = "/api/admin/products/images") => { const r = await ctx.request.post(BASE + path, { headers, data, failOnStatusCode: false, maxRedirects: 0 }); const t = (await r.text()).slice(0, 90).replace(/\s+/g, " "); console.log(`  ${who.padEnd(34)} -> ${r.status()} ${t}`); };
await post(john, "customer, no body", { "content-type": "text/plain" }, "x");
await post(admin, "admin, text/plain body", { "content-type": "text/plain" }, "x");
await post(admin, "admin, cross-origin Origin header", { "content-type": "text/plain", origin: "https://evil.example" }, "x");
console.log("== locale route (POST)");
await post(john, "valid locale en", { "content-type": "application/json" }, JSON.stringify({ locale: "en" }), "/api/locale");
await post(john, "invalid locale", { "content-type": "application/json" }, JSON.stringify({ locale: "<script>" }), "/api/locale");
await post(john, "text/plain body", { "content-type": "text/plain" }, "locale=ar", "/api/locale");
await post(john, "oversized JSON (2MB)", { "content-type": "application/json" }, JSON.stringify({ locale: "en", pad: "x".repeat(2_000_000) }), "/api/locale");
console.log("== Paymob webhook (unauthenticated by design; HMAC is the auth)");
const anon = await b.newContext({ ignoreHTTPSErrors: true });
await post(anon, "no body, JSON", { "content-type": "application/json" }, "{}", "/api/payments/paymob/webhook");
await post(anon, "wrong content-type", { "content-type": "text/plain" }, "x", "/api/payments/paymob/webhook");
await post(anon, "oversized (2MB) JSON", { "content-type": "application/json" }, JSON.stringify({ pad: "x".repeat(2_000_000) }), "/api/payments/paymob/webhook");
await post(anon, "JSON with bogus hmac", { "content-type": "application/json" }, JSON.stringify({ type: "TRANSACTION", obj: { id: 1 } }), "/api/payments/paymob/webhook?hmac=deadbeef");
console.log("== open redirect via callbackUrl");
for (const cb of ["https://evil.example/x", "//evil.example/x", "/\\evil.example", "javascript:alert(1)", "/account/orders"]) {
  const { where, ctx } = await login("john@example.com", "?callbackUrl=" + encodeURIComponent(cb));
  console.log(`  callbackUrl=${cb.padEnd(26)} -> landed on ${new URL(where).origin === BASE ? "same-origin " + new URL(where).pathname : "EXTERNAL " + where}`); await ctx.close();
}
await b.close();
