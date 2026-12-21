#!/usr/bin/env node
/**
 * Real-stack check for TASK-002 (cart persistence & login merge).
 *
 * Unlike the integration tests (which simulate the browser and stub @/auth), this script talks to a
 * RUNNING production server over HTTP, so real Next.js Server Actions, real Auth.js sign-in/sign-out
 * and real Set-Cookie handling are exercised. It is not part of `npm test` because it needs a server.
 *
 *   1. Use a throwaway PostgreSQL database with all migrations applied (never a real one).
 *   2. Build and start the app against it, e.g. (HTTPS URL is required by production env validation):
 *        DATABASE_URL=... AUTH_SECRET=... AUTH_TRUST_HOST=true NEXT_PUBLIC_APP_URL=https://example.com npm run build
 *        (same env) npx next start -p 3100
 *   3. Run:  DATABASE_URL=... BASE=http://localhost:3100 node scripts/cart-e2e-check.mjs
 *
 * TASK-003 adds: stale display-metadata refresh (T3-A) and logout isolation for pending guest carts (T3-B..D).
 *
 * It creates its own uniquely named fixtures and removes them at the end. Exit code is non-zero on any failure.
 */
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(ROOT, "package.json"));
const { Pool } = require("pg");
const bcrypt = require("bcryptjs");

const BASE = process.env.BASE ?? "http://localhost:3100";
const DATABASE_URL = process.env.DATABASE_URL ?? process.env.TEST_DATABASE_URL;
if (!DATABASE_URL) throw new Error("Set DATABASE_URL to a THROWAWAY database.");
if (/prod/i.test(DATABASE_URL)) throw new Error("Refusing to run against something that looks like production.");
const pool = new Pool({ connectionString: DATABASE_URL });
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, ".next/server/server-reference-manifest.json"), "utf8")).node;

// ------------------------------------------------------------------ tiny HTTP "browser"
let ipCounter = 0;
class Jar {
  constructor() { this.c = new Map(); this.lastSetCookies = []; this.ip = `198.51.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`; }
  absorb(res) {
    this.lastSetCookies = res.headers.getSetCookie();
    for (const sc of this.lastSetCookies) {
      const [pair, ...attrs] = sc.split(";");
      const i = pair.indexOf("=");
      const name = pair.slice(0, i).trim(), val = pair.slice(i + 1).trim();
      const a = attrs.map((x) => x.trim());
      const maxAge = a.find((x) => /^max-age/i.test(x)), exp = a.find((x) => /^expires/i.test(x));
      const dead = val === "" || (maxAge && parseInt(maxAge.split("=")[1], 10) <= 0) || (exp && new Date(exp.slice(8)) < new Date());
      if (dead) this.c.delete(name); else this.c.set(name, val);
    }
  }
  header() { return [...this.c].map(([k, v]) => `${k}=${v}`).join("; "); }
  get(name) { return this.c.get(name); }
  hasSession() { return [...this.c.keys()].some((k) => /session-token/.test(k)); }
}
const actionId = (name, file) => Object.entries(manifest).find(([, v]) => v.exportedName === name && v.filename.endsWith(file))?.[0];
const CART = "cart.actions.ts", AUTHF = "auth.actions.ts";

function parseFlight(text) {
  for (const line of text.split("\n")) {
    const m = /^[0-9a-f]+:(\{.*\})$/.exec(line);
    if (!m) continue;
    try { const o = JSON.parse(m[1]); if ("success" in o || "fieldErrors" in o) return o; } catch { /* not JSON */ }
  }
  return null;
}
async function call(jar, name, file, args, path_) {
  const id = actionId(name, file);
  if (!id) throw new Error(`${name} is not a registered Server Action`);
  const headers = { "Next-Action": id, Accept: "text/x-component", Cookie: jar.header(), Origin: BASE, "x-forwarded-for": jar.ip };
  let body;
  if (args && args.form) { // (prevState, FormData) action: referenced form parts first, root model LAST
    const fd = new FormData();
    for (const [k, v] of Object.entries(args.form)) fd.set(`_1_${k}`, v);
    fd.set("0", JSON.stringify([{}, "$K1"]));
    body = fd;
  } else { headers["Content-Type"] = "text/plain;charset=UTF-8"; body = JSON.stringify(args ?? []); }
  const res = await fetch(BASE + path_, { method: "POST", headers, body, redirect: "manual" });
  jar.absorb(res);
  return { status: res.status, result: parseFlight(await res.text()) };
}

// ------------------------------------------------------------------ fixtures
const sfx = randomUUID().slice(0, 8);
const ids = { users: [], variantIds: [], productId: null, categoryId: null };
let productSlug = "";
const V = {};
async function seed() {
  const pw = await bcrypt.hash("E2e-Passw0rd!", 4);
  ids.categoryId = randomUUID(); ids.productId = randomUUID(); productSlug = `e2e-${sfx}`;
  await pool.query(`INSERT INTO "Category"(id,name,slug,status,"updatedAt") VALUES ($1,$2,$3,'ACTIVE',now())`, [ids.categoryId, `E2E ${sfx}`, `e2e-cat-${sfx}`]);
  await pool.query(`INSERT INTO "Product"(id,name,slug,"categoryId",brand,description,"shortDescription",price,status,"updatedAt") VALUES ($1,$2,$3,$4,'Nexora','d','d',100,'ACTIVE',now())`, [ids.productId, `E2E Shirt ${sfx}`, productSlug, ids.categoryId]);
  for (const [k, price, stock] of [["A", 100, 10], ["B", 120, 10], ["C", 80, 10]]) {
    const id = randomUUID(); ids.variantIds.push(id);
    await pool.query(`INSERT INTO "ProductVariant"(id,"productId",sku,name,price,stock,status,"isDefault","updatedAt") VALUES ($1,$2,$3,$4,$5,$6,'ACTIVE',$7,now())`, [id, ids.productId, `E2E-${sfx}-${k}`, k, price, stock, k === "A"]);
    V[k] = { id, sku: `E2E-${sfx}-${k}` };
  }
  return pw;
}
async function newUser(label, pwHash) {
  const id = randomUUID(), email = `e2e-${label}-${sfx}-${randomUUID().slice(0, 4)}@example.com`;
  await pool.query(`INSERT INTO "User"(id,email,name,password,role,"updatedAt") VALUES ($1,$2,$3,$4,'USER',now())`, [id, email, label, pwHash]);
  ids.users.push(id);
  return { id, email, password: "E2e-Passw0rd!" };
}
async function cleanup() {
  const likes = ids.variantIds.map((i) => `%${i}%`);
  if (likes.length) await pool.query(`DELETE FROM "Cart" WHERE items::text LIKE ANY ($1::text[])`, [likes]);
  await pool.query(`DELETE FROM "Cart" WHERE "userId" = ANY ($1::uuid[])`, [ids.users]);
  await pool.query(`DELETE FROM "ProductVariant" WHERE "productId" = $1`, [ids.productId]);
  await pool.query(`DELETE FROM "Product" WHERE id = $1`, [ids.productId]);
  await pool.query(`DELETE FROM "Category" WHERE id = $1`, [ids.categoryId]);
  await pool.query(`DELETE FROM "User" WHERE id = ANY ($1::uuid[])`, [ids.users]);
}

// ------------------------------------------------------------------ actions
const addItem = (jar, key, qty) => call(jar, "addItemToCart", CART, [{ productId: ids.productId, variantId: V[key].id, quantity: qty }], `/product/${productSlug}`);
const getCart = (jar) => call(jar, "getCart", CART, [], "/cart");
const signIn = (jar, u) => call(jar, "signInAction", AUTHF, { form: { email: u.email, password: u.password, callbackUrl: "/" } }, "/auth/signin");
const signUp = (jar, email, password) => call(jar, "signUpAction", AUTHF, { form: { name: "E2E New", email, password, confirmPassword: password, callbackUrl: "/" } }, "/auth/signup");
const signInOk = async (jar, u) => { const r = await signIn(jar, u); if (!jar.hasSession()) throw new Error(`sign-in did not produce a session: ${JSON.stringify(r.result)}`); return r; };
const signOut = (jar) => call(jar, "signOutAction", AUTHF, [], "/cart");
const rows = async (where, params) => (await pool.query(`SELECT id,"userId","sessionCartId",version,items FROM "Cart" WHERE ${where}`, params)).rows;
const lines = (cart) => Object.fromEntries((cart?.items ?? []).map((i) => [i.sku.split("-").pop(), i.quantity]));
const accountCart = async (userId) => (await rows(`"userId"=$1`, [userId]))[0];

// ------------------------------------------------------------------ checks
const results = [];
async function check(name, fn) {
  try { await fn(); results.push([name, true]); console.log(`  PASS  ${name}`); }
  catch (error) { results.push([name, false, error]); console.log(`  FAIL  ${name}\n        ${String(error.message).split("\n")[0]}`); }
}
function eq(actual, expected, msg) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(`${msg ?? "mismatch"}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
const ok = (cond, msg) => { if (!cond) throw new Error(msg); };

try {
  const pwHash = await seed();
  console.log(`E2E fixtures ${sfx} against ${BASE}\n`);

  await check("server action surface: the merge is not a registered/remotely callable action", async () => {
    const names = Object.values(manifest).filter((v) => /actions\/(cart|auth)\.actions/.test(v.filename)).map((v) => v.exportedName);
    ok(!names.some((n) => /merge/i.test(n)), `registered: ${names.join(",")}`);
    ok(names.includes("addItemToCart") && names.includes("signInAction"), "expected cart/auth actions are registered");
  });

  await check("guest cart persists across refreshes; cookie issued once, httpOnly/lax; reads do not write", async () => {
    const guest = new Jar();
    ok((await addItem(guest, "A", 2)).result?.success === true, "add failed");
    const cookie = guest.get("sessionCartId");
    ok(/^guest_[0-9a-f-]{36}$/.test(cookie ?? ""), `cookie not issued: ${cookie}`);
    const before = (await rows(`"sessionCartId"=$1`, [cookie]))[0];
    for (let i = 0; i < 3; i += 1) { const r = await getCart(guest); eq(lines({ items: r.result?.cart?.items }), { A: 2 }, "refresh"); }
    eq(guest.get("sessionCartId"), cookie, "cookie regenerated");
    eq((await rows(`"sessionCartId"=$1`, [cookie]))[0].version, before.version, "reads must not bump version");
    // cookie attributes straight from the wire
    const probe = await fetch(BASE + "/cart", { method: "POST", headers: { "Next-Action": actionId("getCart", CART), Accept: "text/x-component", "Content-Type": "text/plain;charset=UTF-8", Origin: BASE }, body: "[]" });
    const sc = probe.headers.getSetCookie().find((c) => c.startsWith("sessionCartId="));
    ok(sc && /HttpOnly/i.test(sc) && /SameSite=lax/i.test(sc) && /Path=\//i.test(sc) && /Max-Age=2592000/i.test(sc), `cookie attributes: ${sc}`);
  });

  await check("A. guest cart + account with NO cart: sign-in transfers ownership (real Auth.js)", async () => {
    const alice = await newUser("alice", pwHash);
    const g = new Jar();
    await addItem(g, "A", 2); await addItem(g, "B", 1);
    const old = g.get("sessionCartId");
    const guestRow = (await rows(`"sessionCartId"=$1`, [old]))[0];
    await signInOk(g, alice);
    ok(g.hasSession(), "no Auth.js session cookie was issued");
    const acct = await accountCart(alice.id);
    ok(acct, "account has no cart after sign-in (merge did not run)");
    eq(acct.id, guestRow.id, "should be the same row (transfer, not copy)");
    eq(lines(acct), { A: 2, B: 1 }, "items");
    eq((await rows(`"sessionCartId"=$1`, [old])).length, 0, "old guest id must not address a cart any more");
    eq(g.get("sessionCartId"), undefined, "guest cookie must be cleared");
    eq(lines({ items: (await getCart(g)).result?.cart?.items }), { A: 2, B: 1 }, "visible after refresh as the signed-in user");
  });

  await check("B/C/D. both carts: A2,B1 + A3,C2 => A5,B1,C2, guest consumed, one revision", async () => {
    const bob = await newUser("bob", pwHash);
    const b1 = new Jar(); await signInOk(b1, bob); await addItem(b1, "A", 2); await addItem(b1, "B", 1);
    const before = await accountCart(bob.id);
    const g = new Jar(); await addItem(g, "A", 3); await addItem(g, "C", 2);
    const guestId = g.get("sessionCartId");
    await signInOk(g, bob);
    const after = await accountCart(bob.id);
    eq(lines(after), { A: 5, B: 1, C: 2 }, "merged items");
    eq(after.items.length, 3, "no duplicate entries");
    eq(after.version, before.version + 1, "exactly one revision");
    eq((await rows(`"sessionCartId"=$1`, [guestId])).length, 0, "guest cart consumed");
  });

  await check("F. empty / missing / stale guest cart leaves the account cart untouched", async () => {
    const carol = await newUser("carol", pwHash);
    const c1 = new Jar(); await signInOk(c1, carol); await addItem(c1, "A", 2);
    const before = await accountCart(carol.id);
    const stale = new Jar(); stale.c.set("sessionCartId", `guest_${randomUUID()}`);
    await signInOk(stale, carol);
    const none = new Jar(); await signInOk(none, carol);
    const after = await accountCart(carol.id);
    eq([after.id, after.version, lines(after)], [before.id, before.version, { A: 2 }], "account cart changed");
    eq(stale.get("sessionCartId"), undefined, "stale cookie retired");
  });

  await check("E. stock is re-applied at merge and the customer is told once", async () => {
    const dave = await newUser("dave", pwHash);
    try {
      await pool.query(`UPDATE "ProductVariant" SET stock=4 WHERE id=$1`, [V.A.id]);
      const d1 = new Jar(); await signInOk(d1, dave); await addItem(d1, "A", 2);
      const g = new Jar(); await addItem(g, "A", 3); await addItem(g, "C", 1); // 2 + 3 = 5 > stock 4
      await pool.query(`UPDATE "ProductVariant" SET stock=0 WHERE id=$1`, [V.C.id]);
      await signInOk(g, dave);
      eq(lines(await accountCart(dave.id)), { A: 4 }, "A clamped to stock 4, sold-out C removed");
      ok(g.get("cartNotice"), "no notice cookie left for the cart view");
      const first = await getCart(g);
      const msg = (first.result?.errors ?? []).join(" | ");
      ok(/quantity reduced to 4/.test(msg) && /unavailable/.test(msg), `explanations missing: ${msg}`);
      eq(((await getCart(g)).result?.errors ?? []).length, 0, "notice must be shown once");
    } finally {
      // never let one check poison the stock used by the next ones
      await pool.query(`UPDATE "ProductVariant" SET stock=10 WHERE id = ANY ($1::uuid[])`, [[V.A.id, V.B.id, V.C.id]]);
    }
  });

  await check("sign-up (real Auth.js) hands the guest cart to the new account", async () => {
    const g = new Jar(); await addItem(g, "B", 2);
    const email = `e2e-new-${sfx}-${randomUUID().slice(0, 4)}@example.com`;
    await signUp(g, email, "E2e-Passw0rd!");
    const u = (await pool.query(`SELECT id FROM "User" WHERE email=$1`, [email])).rows[0];
    ok(u, "sign-up did not create the user"); ids.users.push(u.id);
    ok(g.hasSession(), "sign-up did not sign the user in");
    eq(lines(await accountCart(u.id)), { B: 2 }, "guest cart not transferred");
  });

  await check("J. simultaneous sign-ins carrying the same guest cart apply it exactly once", async () => {
    const erin = await newUser("erin", pwHash);
    const e1 = new Jar(); await signInOk(e1, erin); await addItem(e1, "A", 2);
    const g = new Jar(); await addItem(g, "A", 3); await addItem(g, "B", 1);
    const copies = [0, 1, 2, 3].map(() => { const j = new Jar(); j.c = new Map(g.c); return j; });
    await Promise.all(copies.map((j) => signIn(j, erin)));
    eq(lines(await accountCart(erin.id)), { A: 5, B: 1 }, "quantities must be applied once");
    eq((await rows(`"userId"=$1`, [erin.id])).length, 1, "exactly one account cart");
    eq((await rows(`"sessionCartId"=$1`, [g.get("sessionCartId")])).length, 0, "guest cart gone");
  });

  await check("K/M. logout isolation: nobody inherits A's cart; A's cart follows A to another device", async () => {
    const a = await newUser("a", pwHash), b = await newUser("b", pwHash);
    const browser = new Jar();
    await signInOk(browser, a); await addItem(browser, "A", 2); await addItem(browser, "B", 1);
    const aBefore = await accountCart(a.id);
    await signOut(browser);
    ok(!browser.hasSession(), "session cookie still present after sign-out");
    eq((await getCart(browser)).result?.cart?.items, [], "A's cart visible to the next guest");
    await addItem(browser, "C", 1);
    await signInOk(browser, b);
    eq(lines(await accountCart(b.id)), { C: 1 }, "B must get only the guest items");
    const aAfter = await accountCart(a.id);
    eq([lines(aAfter), aAfter.version], [{ A: 2, B: 1 }, aBefore.version], "A's cart modified");
    const device2 = new Jar(); await signInOk(device2, a);
    eq(lines({ items: (await getCart(device2)).result?.cart?.items }), { A: 2, B: 1 }, "A on another device");
  });

  await check("forged identifiers cannot read or write an account cart", async () => {
    const f = await newUser("f", pwHash);
    const fb = new Jar(); await signInOk(fb, f); await addItem(fb, "A", 2);
    const row = await accountCart(f.id);
    const attacker = new Jar(); attacker.c.set("sessionCartId", row.sessionCartId); // the account cart's internal id
    eq((await getCart(attacker)).result?.cart?.items, [], "read through forged cookie");
    await call(attacker, "updateCartItem", CART, [{ variantId: V.A.id, quantity: 9 }], "/cart").catch(() => {});
    await call(attacker, "clearCart", CART, [], "/cart");
    const after = await accountCart(f.id);
    eq([lines(after), after.version], [{ A: 2 }, row.version], "account cart touched");
  });


  // ---------------------------------------------------------------- TASK-003
  await check("T3-A. renamed product / new slug / new image / renamed variant+SKU / new price are refreshed on read and persisted once", async () => {
    const g = new Jar(); await addItem(g, "A", 2);
    const cookie = g.get("sessionCartId");
    const before = (await rows(`"sessionCartId"=$1`, [cookie]))[0];
    const newName = `E2E Renamed ${sfx}`, newSlug = `e2e-renamed-${sfx}`;
    try {
      await pool.query(`UPDATE "Product" SET name=$1, slug=$2 WHERE id=$3`, [newName, newSlug, ids.productId]);
      await pool.query(`DELETE FROM "ProductImage" WHERE "productId"=$1`, [ids.productId]);
      await pool.query(`INSERT INTO "ProductImage"(id,"productId",url,"altText",position) VALUES ($1,$2,'/e2e/new-image.jpg','x',0)`, [randomUUID(), ids.productId]);
      await pool.query(`UPDATE "ProductVariant" SET name='Alpha', sku=$1, price=110 WHERE id=$2`, [`E2E-${sfx}-A2`, V.A.id]);
      const item = (await getCart(g)).result?.cart?.items?.[0];
      eq([item?.name, item?.slug, item?.image, item?.sku, item?.variantName, item?.price], [newName, newSlug, "/e2e/new-image.jpg", `E2E-${sfx}-A2`, "Alpha", "110"], "reconciled line");
      const row = (await rows(`"sessionCartId"=$1`, [cookie]))[0];
      eq([row.items[0].name, row.items[0].slug, row.items[0].image, row.version], [newName, newSlug, "/e2e/new-image.jpg", before.version + 1], "stored line / exactly one revision");
      await getCart(g); await getCart(g);
      eq((await rows(`"sessionCartId"=$1`, [cookie]))[0].version, before.version + 1, "later reads must not write");
      // product loses its image -> the existing placeholder
      await pool.query(`DELETE FROM "ProductImage" WHERE "productId"=$1`, [ids.productId]);
      eq((await getCart(g)).result?.cart?.items?.[0]?.image, "/images/placeholder.jpg", "placeholder");
    } finally {
      await pool.query(`UPDATE "Product" SET name=$1, slug=$2 WHERE id=$3`, [`E2E Shirt ${sfx}`, productSlug, ids.productId]);
      await pool.query(`UPDATE "ProductVariant" SET name='A', sku=$1, price=100 WHERE id=$2`, [V.A.sku, V.A.id]);
    }
  });

  /** account `u` has a cart {A:2,B:1}; a browser holds a pending guest cart {A:3,C:2} whose sign-in merge FAILED (real DB trigger). */
  async function pendingGuest(label, pwHash, { keepFailingAtLogout }) {
    const u = await newUser(label, pwHash);
    const dev = new Jar(); await signInOk(dev, u); await addItem(dev, "A", 2); await addItem(dev, "B", 1);
    const aBefore = await accountCart(u.id);
    const g = new Jar(); await addItem(g, "A", 3); await addItem(g, "C", 2);
    const oldId = g.get("sessionCartId");
    const guestRow = (await rows(`"sessionCartId"=$1`, [oldId]))[0];
    const fn = `e2e_fail_${randomUUID().slice(0, 8)}`;
    await pool.query(`CREATE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN IF OLD.id='${guestRow.id}'::uuid THEN RAISE EXCEPTION 'forced failure'; END IF; RETURN OLD; END $f$`);
    await pool.query(`CREATE TRIGGER ${fn} BEFORE DELETE ON "Cart" FOR EACH ROW EXECUTE FUNCTION ${fn}()`);
    const drop = async () => { await pool.query(`DROP TRIGGER IF EXISTS ${fn} ON "Cart"`); await pool.query(`DROP FUNCTION IF EXISTS ${fn}()`); };
    try {
      await signInOk(g, u);
      eq(g.get("sessionCartId"), oldId, "guest cookie kept for retry after the failed merge");
      eq(lines(await accountCart(u.id)), { A: 2, B: 1 }, "failed merge left the account cart untouched");
      if (!keepFailingAtLogout) await drop();
    } catch (e) { await drop(); throw e; }
    return { u, g, oldId, guestRow, aBefore, drop: keepFailingAtLogout ? drop : async () => {} };
  }

  await check("T3-B. logout while the final merge keeps failing: logout succeeds, OLD guest id becomes unusable (even if replayed), next user inherits nothing", async () => {
    const { u, g, oldId, guestRow, aBefore, drop } = await pendingGuest("la", pwHash, { keepFailingAtLogout: true });
    try {
      await signOut(g);
    } finally { await drop(); }
    ok(!g.hasSession(), "session cookie still present after sign-out");
    const fresh = g.get("sessionCartId");
    ok(/^guest_[0-9a-f-]{36}$/.test(fresh ?? ""), `no fresh guest id: ${fresh}`);
    ok(fresh !== oldId, "the old guest id is still in the browser");
    // the rotated cookie as sent on the wire
    const sc = g.lastSetCookies.find((c) => c.startsWith("sessionCartId="));
    ok(sc && /HttpOnly/i.test(sc) && /SameSite=lax/i.test(sc) && /Path=\//i.test(sc) && /Max-Age=2592000/i.test(sc), `rotated cookie attributes: ${sc}`);
    // The OLD identifier must address nothing any more; the abandoned row lives on under a retired key.
    eq((await rows(`"sessionCartId"=$1`, [oldId])).length, 0, "the old guest id must not address any cart");
    const old = (await rows(`id=$1`, [guestRow.id]))[0];
    ok(old && old.userId === null, "abandoned guest cart must remain as an unattached row");
    ok(/^retired_[0-9a-f-]{36}$/.test(old.sessionCartId) && old.sessionCartId !== fresh, `abandoned row key must be retired and not the browser's new id: ${old.sessionCartId}`);
    eq([lines(old), old.version], [{ A: 3, C: 2 }, guestRow.version], "abandoned guest cart contents/version");
    // Someone who copied the old cookie value cannot read, change or inherit it.
    const thief = new Jar(); thief.c.set("sessionCartId", oldId);
    eq((await getCart(thief)).result?.cart?.items, [], "old id must not read the abandoned cart");
    await call(thief, "updateCartItem", CART, [{ variantId: V.A.id, quantity: 9 }], "/cart").catch(() => {});
    await call(thief, "clearCart", CART, [], "/cart");
    eq(lines((await rows(`id=$1`, [guestRow.id]))[0]), { A: 3, C: 2 }, "abandoned cart must be untouched by the old id");
    const aAfter = await accountCart(u.id);
    eq([aAfter.id, aAfter.version, lines(aAfter)], [aBefore.id, aBefore.version, { A: 2, B: 1 }], "A's account cart intact");
    eq((await getCart(g)).result?.cart?.items, [], "anonymous browser sees an empty cart");
    const b = await newUser("lb", pwHash);
    await signInOk(g, b);
    eq(await accountCart(b.id), undefined, "B must not receive A's account cart or A's pending guest cart");
    const c2 = await newUser("lc2", pwHash), viaOld = new Jar(); viaOld.c.set("sessionCartId", oldId);
    await signInOk(viaOld, c2);
    eq(await accountCart(c2.id), undefined, "signing in with the copied old cookie must attach nothing");
    eq((await rows(`id=$1`, [guestRow.id]))[0]?.userId, null, "abandoned cart still unattached");
    // addItemToCart through the old id: it is NOT revoked (it can start a brand-new cart) but the abandoned cart is unrecoverable.
    const replay = new Jar(); replay.c.set("sessionCartId", oldId);
    eq((await addItem(replay, "B", 1)).result?.success, true, "old id is still accepted as a new identity");
    const reborn = (await rows(`"sessionCartId"=$1`, [oldId]))[0];
    ok(reborn && reborn.id !== guestRow.id && reborn.userId === null, "old id must start a different, new cart row");
    eq(lines(reborn), { B: 1 }, "replayed add contains only the newly added item");
    const abandonedNow = (await rows(`id=$1`, [guestRow.id]))[0];
    eq([abandonedNow.userId, lines(abandonedNow), abandonedNow.version, /^retired_/.test(abandonedNow.sessionCartId)], [null, { A: 3, C: 2 }, guestRow.version, true], "abandoned cart untouched and still retired");
  });

  await check("T3-C. logout whose final merge succeeds: guest items land in A's cart once, guest id retired, fresh anonymous identity", async () => {
    const { u, g, oldId, guestRow, aBefore } = await pendingGuest("lc", pwHash, { keepFailingAtLogout: false });
    await signOut(g);
    ok(!g.hasSession(), "session cookie still present after sign-out");
    const merged = await accountCart(u.id);
    eq(lines(merged), { A: 5, B: 1, C: 2 }, "merged items");
    eq([merged.items.length, merged.version], [3, aBefore.version + 1], "no duplicates, one revision");
    eq((await rows(`id=$1`, [guestRow.id])).length, 0, "guest cart consumed");
    const fresh = g.get("sessionCartId");
    ok(/^guest_[0-9a-f-]{36}$/.test(fresh ?? "") && fresh !== oldId, `fresh anonymous identity expected, got ${fresh}`);
    eq(g.get("cartNotice"), undefined, "leaving user's notices dropped");
    eq((await getCart(g)).result?.cart?.items, [], "anonymous and empty");
  });

  await check("T3-D. plain logout keeps the account cart; forged guest cookie at logout attaches nothing and exposes nothing", async () => {
    const x = await newUser("lx", pwHash), victim = await newUser("lv", pwHash);
    const vb = new Jar(); await signInOk(vb, victim); await addItem(vb, "B", 2);
    const vRow = await accountCart(victim.id);
    const xb = new Jar(); await signInOk(xb, x); await addItem(xb, "A", 1);
    const xBefore = await accountCart(x.id);
    xb.c.set("sessionCartId", vRow.sessionCartId); // forged: the victim's internal account-cart id
    await signOut(xb);
    ok(!xb.hasSession(), "session cookie still present");
    ok(xb.get("sessionCartId") !== vRow.sessionCartId && /^guest_/.test(xb.get("sessionCartId") ?? ""), "forged id replaced by a fresh guest id");
    const vAfter = await accountCart(victim.id), xAfter = await accountCart(x.id);
    eq([vAfter.id, vAfter.version, lines(vAfter)], [vRow.id, vRow.version, { B: 2 }], "victim cart untouched");
    eq([xAfter.id, xAfter.version, lines(xAfter)], [xBefore.id, xBefore.version, { A: 1 }], "X's own cart untouched");
    eq((await getCart(xb)).result?.cart?.items, [], "anonymous browser sees nothing");
    // anonymous sign-out must not orphan an anonymous visitor's own cart
    const anon = new Jar(); await addItem(anon, "C", 1); const id = anon.get("sessionCartId");
    await signOut(anon);
    eq(anon.get("sessionCartId"), id, "anonymous visitor's cookie must be left alone");
  });

  await check("T3-E. logout FAILS CLOSED when the old guest identity cannot be retired (real Auth.js): still signed in, nothing changed; a retry then succeeds", async () => {
    const { u, g, oldId, guestRow, aBefore, drop } = await pendingGuest("ld", pwHash, { keepFailingAtLogout: true });
    const fn2 = `e2e_fail_upd_${randomUUID().slice(0, 8)}`;
    await pool.query(`CREATE FUNCTION ${fn2}() RETURNS trigger LANGUAGE plpgsql AS $f$ BEGIN IF OLD.id='${guestRow.id}'::uuid THEN RAISE EXCEPTION 'forced failure'; END IF; RETURN NEW; END $f$`);
    await pool.query(`CREATE TRIGGER ${fn2} BEFORE UPDATE ON "Cart" FOR EACH ROW EXECUTE FUNCTION ${fn2}()`);
    let failed;
    try {
      failed = await signOut(g);
    } finally {
      await pool.query(`DROP TRIGGER IF EXISTS ${fn2} ON "Cart"`); await pool.query(`DROP FUNCTION IF EXISTS ${fn2}()`);
      await drop();
    }
    ok(failed.status >= 400, `a failed logout must not look successful (status ${failed.status})`);
    ok(g.hasSession(), "session cookie must still be present: the sign-out must not have completed");
    eq(g.get("sessionCartId"), oldId, "browser identity untouched by a failed logout");
    const row = (await rows(`"sessionCartId"=$1`, [oldId]))[0];
    ok(row && row.id === guestRow.id && row.userId === null, "abandoned guest cart unchanged and unattached");
    eq(lines(row), { A: 3, C: 2 }, "abandoned guest cart contents");
    const aMid = await accountCart(u.id);
    eq([aMid.id, aMid.version, lines(aMid)], [aBefore.id, aBefore.version, { A: 2, B: 1 }], "account cart intact");
    // database healthy again: the retry completes and retires the old id
    await signOut(g);
    ok(!g.hasSession(), "retry must complete the logout");
    ok(/^guest_[0-9a-f-]{36}$/.test(g.get("sessionCartId") ?? "") && g.get("sessionCartId") !== oldId, "fresh independent guest id after the retry");
    eq((await rows(`"sessionCartId"=$1`, [oldId])).length, 0, "old id addresses nothing after the retry");
  });

  await check("wrong password: sign-in fails, no merge, guest cart kept", async () => {
    const h = await newUser("h", pwHash);
    const g = new Jar(); await addItem(g, "A", 1);
    const id = g.get("sessionCartId");
    const r = await signIn(g, { ...h, password: "nope-nope-nope" });
    ok(!g.hasSession(), "a session was issued for a wrong password");
    eq(r.result?.success, false, "expected failure state");
    eq(g.get("sessionCartId"), id, "guest cookie must remain");
    eq(lines((await rows(`"sessionCartId"=$1`, [id]))[0]), { A: 1 }, "guest cart must remain");
    eq(await accountCart(h.id), undefined, "no account cart must be created");
  });
} finally {
  await cleanup().catch((e) => console.error("cleanup failed:", e.message));
  await pool.end();
}
const failed = results.filter((r) => !r[1]);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
