import { createRequire } from "node:module";
const require = createRequire("/opt/npm-global/lib/node_modules/");
const { chromium } = require("playwright");
import { execSync } from "node:child_process";
const BASE = "https://localhost:3443", PASS = process.env.SEED_PASSWORD;
const F = JSON.parse(process.env.FIX);
const browser = await chromium.launch({ executablePath: "/opt/pw-browsers/chromium-1243/chrome-linux64/chrome", args: ["--no-sandbox"] });
const sql = (q) => execSync(`psql "${QA_DB_URL_BASE}/nexora_p9_browser" -Atc "${q}"`);
async function login(email) {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true }); const pg = await ctx.newPage();
  await pg.goto(BASE + "/auth/signin", { waitUntil: "networkidle" });
  await pg.fill('input[type="email"]', email); await pg.fill('input[type="password"]', PASS);
  await Promise.all([pg.waitForURL((u) => !u.pathname.startsWith("/auth/signin"), { timeout: 20000 }).catch(() => {}), pg.click('button[type="submit"]')]);
  await pg.close(); return ctx;
}
const MARKERS = ["ZZMARKER", "ZZSECRET", "ZZSUPPORT", "ZZADMINREPLY", "ZZADDR", "qa-bella@", "qa-demoted@", "+201099999999"];
const rows = [];
async function probe(actor, ctx, method, path, opts = {}) {
  const url = BASE + path + (opts.rsc ? (path.includes("?") ? "&" : "?") + "_rsc=qa9" : "");
  const res = await ctx.request.fetch(url, { method, maxRedirects: opts.rsc ? 2 : 0, headers: opts.headers || {}, data: opts.data, failOnStatusCode: false });
  const body = (await res.text()).slice(0, 4_000_000);
  const hits = MARKERS.filter((m) => body.includes(m));
  rows.push({ actor, kind: opts.rsc ? "RSC" : (path.startsWith("/api") ? "API" : "PAGE"), method, path: path.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, (m) => "<" + (Object.entries(F).find(([, v]) => v === m)?.[0] ?? "uuid") + ">"), status: res.status(), loc: (res.headers()["location"] || "").replace(BASE, "").slice(0, 50), ct: (res.headers()["content-type"] || "").split(";")[0], hits: hits.join(","), len: body.length, norm: body.replace(/nonce="[^"]*"|nonce-[A-Za-z0-9+\/=]+|\/_next\/static\/[^"\s\\]+|"[a-f0-9-]{36}"|[0-9a-f]{8}-[0-9a-f-]{27}/g, "").replace(/\s+/g," ").length, body: opts.keep ? body.slice(0, 200) : undefined });
}
const anon = await browser.newContext({ ignoreHTTPSErrors: true });
const john = await login("john@example.com"), admin = await login("admin@example.com"), bella = await login("qa-bella@example.com");
sql(`update \\"User\\" set role='ADMIN' where email='qa-demoted@example.com'`);
const demoted = await login("qa-demoted@example.com");
const demotedCanAdmin = await demoted.request.fetch(BASE + "/admin/support", { maxRedirects: 0, failOnStatusCode: false });
console.error("pre-demotion admin page status:", demotedCanAdmin.status());
sql(`update \\"User\\" set role='USER' where email='qa-demoted@example.com'`);

const adminPages = ["/admin", "/admin/customers", "/admin/orders", `/admin/orders/${F.orderB}`, "/admin/payments", "/admin/payments/reconciliation", "/admin/support", `/admin/support/${F.convB}`, "/admin/notifications", "/admin/inventory", "/admin/coupons", "/admin/products"];
const RSC = { rsc: true, headers: { RSC: "1" } };
for (const [name, ctx] of [["anon", anon], ["john(customer)", john], ["demoted-admin", demoted]]) for (const p of adminPages) { await probe(name, ctx, "GET", p); await probe(name, ctx, "GET", p, RSC); }
const adminApis = ["/api/admin/notifications", "/api/admin/notifications/unread-count", "/api/support/admin/conversations", `/api/support/admin/conversations/${F.convB}`];
for (const [name, ctx] of [["anon", anon], ["john(customer)", john], ["demoted-admin", demoted]]) for (const p of adminApis) await probe(name, ctx, "GET", p);
// IDOR: john -> bella's resources
for (const p of [`/order/${F.orderB}`, `/account/support/${F.convB}`, `/order/00000000-0000-4000-8000-000000000000`, `/order/not-a-uuid`, `/account/support/not-a-uuid`, `/account/support/00000000-0000-4000-8000-000000000000`]) { await probe("john", john, "GET", p); await probe("john", john, "GET", p, RSC); }
for (const p of [`/api/support/conversation/${F.convB}`, `/api/support/conversation/${F.convB}?afterSeq=0`, `/api/support/conversation/00000000-0000-4000-8000-000000000000`, `/api/support/conversation/not-a-uuid`, "/api/support/conversation", "/api/notifications", "/api/notifications/unread-count"]) await probe("john", john, "GET", p, { keep: true });
// control: owner and admin can see the data
await probe("bella(owner)", bella, "GET", `/account/support/${F.convB}`); await probe("bella(owner)", bella, "GET", `/order/${F.orderB}`);
await probe("admin", admin, "GET", `/admin/support/${F.convB}`); await probe("admin", admin, "GET", "/admin/customers");
await probe("admin", admin, "GET", "/api/support/admin/conversations", { keep: true });
// anonymous on customer/protected
for (const p of ["/api/notifications", "/api/support/conversation", "/api/admin/notifications", "/api/admin/products/images", `/account/support/${F.convB}`, "/checkout", "/account/orders"]) await probe("anon", anon, "GET", p, { keep: true });
// methods
await probe("anon", anon, "POST", "/api/support/conversation", { data: "{}", headers: { "content-type": "application/json" }, keep: true });
await probe("john", john, "POST", "/api/notifications", { data: "{}", headers: { "content-type": "application/json" }, keep: true });
await probe("john", john, "DELETE", "/api/support/conversation", { keep: true });
await probe("john", john, "POST", "/api/admin/products/images", { data: "x", headers: { "content-type": "text/plain" }, keep: true });
await probe("anon", anon, "POST", "/api/admin/products/images", { data: "x", headers: { "content-type": "text/plain" }, keep: true });
for (const p of ["/api/ai/public/chat", "/api/ai/public/session", "/assistant", "/api/ai/other", "/assistant/x", "/api/ai/public/chat/x"]) await probe("anon", anon, "GET", p, { keep: true });
await browser.close();
for (const r of rows) console.log([r.actor.padEnd(14), r.kind.padEnd(4), r.method.padEnd(6), String(r.status), (r.loc ? "->" + r.loc : "").padEnd(24), r.ct.padEnd(17), r.hits ? "LEAK[" + r.hits + "]" : "-", r.path, r.body ? "| " + r.body.replace(/\s+/g, " ").slice(0, 70) : ""].join(" "));
