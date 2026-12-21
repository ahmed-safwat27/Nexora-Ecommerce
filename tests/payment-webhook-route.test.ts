// Phase 5: the webhook route's behavior BEFORE any database access. Every case here must be rejected, acknowledged or
// refused without touching an order or payment, so this file needs no database (DATABASE_URL is a placeholder that is
// never connected to). The full database-backed behavior is in tests/integration/paymob-db.test.ts.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, describe, it } from "node:test";

const HMAC_SECRET = "hmac_route_fixture";
const callback = { amount_cents: 12500, created_at: "2026-12-05T10:00:00", currency: "EGP", error_occured: false, has_parent_transaction: false, id: 55, integration_id: 99, is_3d_secure: true, is_auth: false, is_capture: false, is_refunded: false, is_standalone_payment: true, is_voided: false, order: { id: 77, merchant_order_id: "NX-ABCDEF123456" }, owner: 1, pending: false, source_data: { pan: "2346", sub_type: "MasterCard", type: "card" }, success: true };

describe("Paymob webhook route: rejections that happen before any database access", () => {
  let POST: (request: Request) => Promise<Response>;
  let route: Record<string, unknown>;
  let canonical: (value: unknown) => string;
  const logged: unknown[][] = [];
  const realError = console.error; const realInfo = console.info;

  before(async () => {
    Object.assign(process.env, { DATABASE_URL: "postgresql://nobody:nothing@127.0.0.1:1/never", AUTH_SECRET: "route-test-secret", PAYMENT_PROVIDER: "PAYMOB", PAYMOB_BASE_URL: "https://accept.paymob.test", PAYMOB_SECRET_KEY: "sk_route_secret", PAYMOB_PUBLIC_KEY: "pk_route", PAYMOB_HMAC_SECRET: HMAC_SECRET, PAYMOB_INTEGRATION_ID: "99" });
    const req = createRequire(__filename);
    req.cache[req.resolve("server-only")] = { id: "server-only", filename: req.resolve("server-only"), loaded: true, exports: {} } as never;
    route = await import("../app/api/payments/paymob/webhook/route");
    POST = route.POST as typeof POST;
    canonical = (await import("../lib/payments/providers/paymob-utils")).canonicalPaymobHmac;
    console.error = (...args: unknown[]) => { logged.push(args); };
    console.info = (...args: unknown[]) => { logged.push(args); };
  });
  after(() => { console.error = realError; console.info = realInfo; });

  const sign = (value: unknown) => createHmac("sha512", HMAC_SECRET).update(canonical(value)).digest("hex");
  const send = (body: BodyInit | null, hmac: string | null, headers: Record<string, string> = { "content-type": "application/json" }) =>
    POST(new Request(`https://shop.test/api/payments/paymob/webhook${hmac === null ? "" : `?hmac=${hmac}`}`, { method: "POST", headers, body }));

  it("only POST is exported", () => { assert.deepEqual(Object.keys(route).filter((key) => /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(key)), ["POST"]); });

  it("rejects a non-JSON content type with 415, before reading the body", async () => {
    assert.equal((await send("x", "h", { "content-type": "text/plain" })).status, 415);
    assert.equal((await send("x", "h", { "content-type": "application/x-www-form-urlencoded" })).status, 415);
    assert.equal((await send("x", "h", {})).status, 415);
  });

  it("rejects an oversized declared length with 413", async () => {
    assert.equal((await send("{}", "h", { "content-type": "application/json", "content-length": "262145" })).status, 413);
  });

  it("rejects an oversized streamed body with 413 even when Content-Length is absent or false", async () => {
    const chunk = new Uint8Array(100_000).fill(97);
    let n = 0;
    const stream = () => new ReadableStream<Uint8Array>({ pull(controller) { if (n++ < 5) controller.enqueue(chunk); else controller.close(); } });
    n = 0;
    const noLength = new Request("https://shop.test/api/payments/paymob/webhook?hmac=h", { method: "POST", headers: { "content-type": "application/json" }, body: stream(), duplex: "half" } as RequestInit);
    assert.equal((await POST(noLength)).status, 413);
    n = 0;
    const lying = new Request("https://shop.test/api/payments/paymob/webhook?hmac=h", { method: "POST", headers: { "content-type": "application/json", "content-length": "10" }, body: stream(), duplex: "half" } as RequestInit);
    assert.equal((await POST(lying)).status, 413);
  });

  it("rejects missing, malformed and wrong signatures with 400 and a generic body", async () => {
    const body = JSON.stringify({ type: "TRANSACTION", obj: callback });
    for (const hmac of [null, "", "zz", "0".repeat(128), createHmac("sha512", "other").update(canonical(callback)).digest("hex")]) {
      const response = await send(body, hmac);
      assert.equal(response.status, 400, String(hmac));
      assert.deepEqual(await response.json(), { error: "Invalid payment callback." });
    }
  });

  it("rejects a modified body, malformed JSON and an empty body with 400", async () => {
    const signature = sign(callback);
    assert.equal((await send(JSON.stringify({ type: "TRANSACTION", obj: { ...callback, amount_cents: 1 } }), signature)).status, 400);
    assert.equal((await send("{ nope", signature)).status, 400);
    assert.equal((await send("", signature)).status, 400);
    assert.equal((await send("null", signature)).status, 400);
    assert.equal((await send("[]", signature)).status, 400);
  });

  it("acknowledges a TOKEN callback with 200 and never authenticates or applies it", async () => {
    const response = await send(JSON.stringify({ type: "TOKEN", obj: { token: "tok_fixture" } }), null);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { accepted: true, result: "ignored" });
  });

  // Phase 6 (deliberate change to a Phase 5.1 expectation): an AUTHENTICATED child transaction (refund, void, capture) is still
  // never applied to a payment, but it is now recorded as a reconciliation case so an administrator sees it. That needs the
  // database, so with no database the callback is answered with a retryable 500 instead of being silently acknowledged and lost.
  // The success path (200 { accepted: true, result: "ignored" } plus the stored case) is covered against real PostgreSQL in
  // tests/integration/reconciliation-db.test.ts and tests/integration/paymob-integrity-db.test.ts.
  it("an authenticated child transaction is never applied; if its reconciliation case cannot be stored the answer is a retryable 500", async () => {
    const child = { ...callback, has_parent_transaction: true };
    const before = logged.length;
    const response = await send(JSON.stringify({ type: "TRANSACTION", obj: child }), sign(child));
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: "Payment callback could not be processed." });
    const text = JSON.stringify(logged.slice(before));
    for (const sensitive of ["2346", "MasterCard", HMAC_SECRET, "nobody:nothing", "127.0.0.1"]) assert.equal(text.includes(sensitive), false, sensitive);
  });

  it("a VALID callback that Nexora cannot store (database down) answers a retryable 500, not a rejection", async () => {
    const before = logged.length;
    const response = await send(JSON.stringify({ type: "TRANSACTION", obj: callback }), sign(callback));
    assert.equal(response.status, 500, "a genuine payment confirmation must be redeliverable");
    assert.deepEqual(await response.json(), { error: "Payment callback could not be processed." });
    const text = JSON.stringify(logged.slice(before));
    assert.match(text, /commerce\.payment\.webhook_processing_failed/);
    for (const sensitive of ["2346", "MasterCard", HMAC_SECRET, "nobody:nothing", "127.0.0.1"]) assert.equal(text.includes(sensitive), false, sensitive);
  });

  it("never logs the callback payload, card details, the signature or any secret", async () => {
    const before = logged.length;
    const body = JSON.stringify({ type: "TRANSACTION", obj: callback });
    await send(body, "f".repeat(128));
    await send("{ nope", "abc");
    const text = JSON.stringify(logged.slice(before));
    assert.match(text, /commerce\.payment\.webhook_rejected/);
    for (const sensitive of ["2346", "MasterCard", "NX-ABCDEF123456", "f".repeat(20), HMAC_SECRET, "sk_route_secret", "nope"]) assert.equal(text.includes(sensitive), false, sensitive);
  });
});
