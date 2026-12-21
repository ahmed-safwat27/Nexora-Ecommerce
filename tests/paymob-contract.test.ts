import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { describe, it } from "node:test";
import { PAYMOB_REQUEST_TIMEOUT_MS, PaymobProvider } from "../lib/payments/providers/paymob";
import { PAYMOB_HMAC_FIELDS, PaymobCallbackIgnored, buildPaymobIntention, canonicalPaymobHmac, mapPaymobStatus, paymobCents, verifyPaymobHmac } from "../lib/payments/providers/paymob-utils";

const SECRET = "fixture-hmac-secret";
const sign = (value: unknown) => createHmac("sha512", SECRET).update(canonicalPaymobHmac(value)).digest("hex");
const callback = { amount_cents: 12500, created_at: "2026-08-15T00:00:00", currency: "EGP", error_occured: false, has_parent_transaction: false, id: 55, integration_id: 99, is_3d_secure: true, is_auth: false, is_capture: false, is_refunded: false, is_standalone_payment: true, is_voided: false, order: { id: 77, merchant_order_id: "NX-ABCDEF123456" }, owner: 1, pending: false, source_data: { pan: "2346", sub_type: "MasterCard", type: "card" }, success: true };
const provider = (fetcher: typeof fetch = fetch, timeoutMs?: number) => new PaymobProvider({ baseUrl: "https://accept.paymob.test/", secretKey: "sk_fixture_secret", publicKey: "pk_fixture_public", hmacSecret: SECRET, integrationId: 99, fetcher, timeoutMs });
const post = (value: unknown, signature: string | null = sign((value as { obj?: unknown }).obj ?? value)) => provider().handleWebhook(new TextEncoder().encode(JSON.stringify(value)), signature);
const intent = { orderId: "order", orderNumber: "NX-ABCDEF123456", amount: "125.00", currency: "EGP", idempotencyKey: "key-1", customer: { firstName: "Nora", lastName: "Ali", email: "nora@example.com", phone: "+201001234567", address: "10 Nile Street", city: "Cairo", country: "Egypt", postalCode: "11511" }, items: [{ name: "Mug", description: "SKU-1", amount: "125.00", quantity: 1 }] };

describe("Paymob official-documentation vectors", () => {
  it("builds the canonical HMAC string exactly like Paymob's documented sample", () => {
    // From developers.paymob.com "HMAC Transaction Callback" (verified 2026-12-05).
    const sample = { amount_cents: 100000, created_at: "2024-06-13T11:33:44.592345", currency: "EGP", error_occured: false, has_parent_transaction: false, id: 192036465, integration_id: 4097558, is_3d_secure: true, is_auth: false, is_capture: false, is_refunded: false, is_standalone_payment: true, is_voided: false, order: { id: 217503754 }, owner: 302852, pending: false, source_data: { pan: "2346", sub_type: "MasterCard", type: "card" }, success: true };
    assert.equal(canonicalPaymobHmac(sample), "1000002024-06-13T11:33:44.592345EGPfalsefalse1920364654097558truefalsefalsefalsetruefalse217503754302852false2346MasterCardcardtrue");
  });

  it("uses the documented 20 fields in lexicographic order", () => {
    assert.equal(PAYMOB_HMAC_FIELDS.length, 20);
    assert.deepEqual([...PAYMOB_HMAC_FIELDS], [...PAYMOB_HMAC_FIELDS].sort());
  });

  it("a one-character change to any signed field invalidates the signature", () => {
    const signature = sign(callback);
    assert.equal(verifyPaymobHmac(callback, signature, SECRET), true);
    assert.equal(verifyPaymobHmac({ ...callback, amount_cents: 12501 }, signature, SECRET), false);
    assert.equal(verifyPaymobHmac({ ...callback, success: false }, signature, SECRET), false);
    assert.equal(verifyPaymobHmac({ ...callback, order: { ...callback.order, id: 78 } }, signature, SECRET), false);
    assert.equal(verifyPaymobHmac(callback, signature.slice(0, -1) + (signature.endsWith("0") ? "1" : "0"), SECRET), false);
    assert.equal(verifyPaymobHmac(callback, signature, "another-secret"), false);
    assert.equal(verifyPaymobHmac(callback, null, SECRET), false);
    assert.equal(verifyPaymobHmac(callback, "", SECRET), false);
    assert.equal(verifyPaymobHmac(callback, "not-hex-at-all", SECRET), false);
    assert.equal(verifyPaymobHmac(callback, signature.toUpperCase(), SECRET), true, "hex case is not significant");
  });
});

describe("Paymob Payment Intention request", () => {
  it("sends the documented method, URL, auth header and server-side amount", async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const fetcher = (async (url: string, init: RequestInit) => { seen = { url, init }; return new Response(JSON.stringify({ id: "pi_x", intention_order_id: 77, client_secret: "cs_fixture" }), { status: 201 }); }) as unknown as typeof fetch;
    const result = await provider(fetcher).createPayment(intent);
    assert.equal(seen?.url, "https://accept.paymob.test/v1/intention/");
    assert.equal(seen?.init.method, "POST");
    const headers = seen?.init.headers as Record<string, string>;
    assert.equal(headers.Authorization, "Token sk_fixture_secret");
    assert.equal(headers["Content-Type"], "application/json");
    const body = JSON.parse(String(seen?.init.body));
    assert.equal(body.amount, 12500);
    assert.equal(body.currency, "EGP");
    assert.deepEqual(body.payment_methods, [99]);
    assert.equal(body.special_reference, "NX-ABCDEF123456");
    assert.equal(body.items.reduce((sum: number, item: { amount: number; quantity: number }) => sum + item.amount * item.quantity, 0), body.amount, "items must add up to the amount");
    assert.equal(body.billing_data.country, "EG");
    assert.equal(body.extras.idempotency_key, "key-1");
    assert.equal(result.providerPaymentId, "77");
    assert.equal(result.status, "PENDING");
    assert.equal(result.redirectUrl, "https://accept.paymob.test/unifiedcheckout/?publicKey=pk_fixture_public&clientSecret=cs_fixture");
  });

  it("never sends the secret key, HMAC secret or delivery details in the request body", async () => {
    let body = "";
    const fetcher = (async (_url: string, init: RequestInit) => { body = String(init.body); return new Response(JSON.stringify({ intention_order_id: 5, client_secret: "cs" }), { status: 201 }); }) as unknown as typeof fetch;
    await provider(fetcher).createPayment(intent);
    for (const secret of ["sk_fixture_secret", SECRET, "pk_fixture_public"]) assert.equal(body.includes(secret), false, secret);
  });

  it("refuses an incomplete response instead of guessing an identifier", async () => {
    const respond = (data: unknown, status = 201) => (async () => new Response(JSON.stringify(data), { status })) as unknown as typeof fetch;
    await assert.rejects(provider(respond({ id: "pi_only_intention_id", client_secret: "cs" })).createPayment(intent), /incomplete/, "the intention id cannot be matched to a callback");
    await assert.rejects(provider(respond({ id: 123456, client_secret: "cs" })).createPayment(intent), /incomplete/, "even a numeric intention id is not the order id");
    await assert.rejects(provider(respond({ id: "123456", client_secret: "cs" })).createPayment(intent), /incomplete/);
    await assert.rejects(provider(respond({ intention_order_id: 7 })).createPayment(intent), /incomplete/);
    await assert.rejects(provider(respond({ intention_order_id: 7, client_secret: "" })).createPayment(intent), /incomplete/);
    await assert.rejects(provider(respond({ intention_order_id: "abc", client_secret: "cs" })).createPayment(intent), /incomplete/);
    await assert.rejects(provider(respond({ intention_order_id: null, client_secret: "cs" })).createPayment(intent), /incomplete/);
    await assert.rejects(provider(respond({ intention_order_id: 7, client_secret: 123 })).createPayment(intent), /incomplete/);
  });

  it("surfaces provider errors without echoing the response body", async () => {
    const fetcher = (async () => new Response(JSON.stringify({ detail: "sk_leaky_value" }), { status: 401 })) as unknown as typeof fetch;
    await assert.rejects(provider(fetcher).createPayment(intent), (error: Error) => /401/.test(error.message) && !error.message.includes("sk_leaky_value"));
    const unreadable = (async () => new Response("<html>gateway</html>", { status: 200 })) as unknown as typeof fetch;
    await assert.rejects(provider(unreadable).createPayment(intent), /unreadable/);
  });

  it("turns a network failure into a clean failed attempt without leaking details", async () => {
    const fetcher = (async () => { throw new TypeError("fetch failed: connect ECONNREFUSED 10.0.0.1 token=sk_fixture_secret"); }) as unknown as typeof fetch;
    await assert.rejects(provider(fetcher).createPayment(intent), (error: Error) => /could not reach/.test(error.message) && !error.message.includes("sk_fixture_secret") && !error.message.includes("10.0.0.1"));
  });

  it("aborts a hung provider call instead of waiting forever", async () => {
    let aborted = false;
    const fetcher = ((_url: string, init: RequestInit) => new Promise((_resolve, reject) => { init.signal?.addEventListener("abort", () => { aborted = true; reject(init.signal?.reason); }); })) as unknown as typeof fetch;
    const started = Date.now();
    // AbortSignal.timeout() uses an unref'd timer; a real hung request has an open socket that keeps the loop alive, a fake does not.
    const keepAlive = setInterval(() => undefined, 1_000);
    try { await assert.rejects(provider(fetcher, 50).createPayment(intent), /timed out/); } finally { clearInterval(keepAlive); }
    assert.equal(aborted, true);
    assert.ok(Date.now() - started < 2_000);
    assert.equal(PAYMOB_REQUEST_TIMEOUT_MS, 10_000);
  });

  it("rejects an invalid timeout configuration", () => {
    assert.throws(() => provider(fetch, 0));
    assert.throws(() => provider(fetch, 60_001));
    assert.throws(() => provider(fetch, 1.5));
  });

  it("refuses to build an intention for a non-EGP currency or a malformed amount", () => {
    assert.throws(() => buildPaymobIntention({ ...intent, currency: "USD" }, 99));
    assert.throws(() => buildPaymobIntention({ ...intent, amount: "12.345" }, 99));
    assert.throws(() => buildPaymobIntention({ ...intent, amount: "-1.00" }, 99));
    assert.throws(() => buildPaymobIntention({ ...intent, customer: undefined }, 99));
  });
});

describe("Paymob transaction status mapping", () => {
  it("maps ordinary outcomes", () => {
    assert.equal(mapPaymobStatus(callback), "PAID");
    assert.equal(mapPaymobStatus({ ...callback, success: false, error_occured: true }), "FAILED");
    assert.equal(mapPaymobStatus({ ...callback, success: false }), "FAILED");
    assert.equal(mapPaymobStatus({ ...callback, success: false, pending: true }), "PENDING");
    assert.equal(mapPaymobStatus({ ...callback, success: true, pending: true }), "PENDING");
    assert.throws(() => mapPaymobStatus({}));
  });

  it("does not read an uncaptured authorization as a collection", () => {
    assert.equal(mapPaymobStatus({ ...callback, is_auth: true, is_capture: false }), "AUTHORIZED");
    assert.equal(mapPaymobStatus({ ...callback, is_auth: true, is_capture: true }), "PAID");
    assert.equal(mapPaymobStatus({ ...callback, is_auth: true, success: false }), "FAILED");
  });

  it("never classifies a refund from the unsigned refunded amount (Phase 5.1)", () => {
    // Phase 5 mapped these to REFUNDED / PARTIALLY_REFUNDED from `refunded_amount_cents`. Paymob does not sign that
    // field, so any value below can be substituted under a valid signature; every one of them is now the same report.
    for (const refunded of [12500, "12500", 5000, 0, null, -5, undefined]) assert.equal(mapPaymobStatus({ ...callback, is_refunded: true, refunded_amount_cents: refunded }), "REFUND_REPORTED", String(refunded));
    assert.equal(mapPaymobStatus({ ...callback, is_refunded: true, amount_cents: 0, refunded_amount_cents: 0 }), "REFUND_REPORTED");
    assert.equal(mapPaymobStatus({ ...callback, is_voided: true }), "CANCELLED");
  });

  it("parses cents strictly", () => {
    assert.equal(paymobCents(100), 100);
    assert.equal(paymobCents("100"), 100);
    for (const bad of [1.5, -1, "1.5", "-1", "", " ", null, undefined, NaN, Infinity, "1e3", {}, [], true]) assert.equal(paymobCents(bad), undefined, String(bad));
  });
});

describe("Paymob webhook authentication (provider level)", () => {
  it("returns the authenticated amount and currency for the event processor to compare", async () => {
    const event = await post({ type: "TRANSACTION", obj: callback });
    assert.deepEqual(event, { providerEventId: "transaction:55:PAID", providerPaymentId: "77", status: "PAID", amountCents: 12500, currency: "EGP" });
  });

  it("rejects a missing, empty, malformed or wrong signature", async () => {
    await assert.rejects(post({ obj: callback }, null), /signature/);
    await assert.rejects(post({ obj: callback }, ""), /signature/);
    await assert.rejects(post({ obj: callback }, "zz"), /signature/);
    await assert.rejects(post({ obj: callback }, "0".repeat(128)), /signature/);
    await assert.rejects(post({ obj: callback }, createHmac("sha512", "wrong").update(canonicalPaymobHmac(callback)).digest("hex")), /signature/);
  });

  it("rejects a callback whose body was modified after signing", async () => {
    const signature = sign(callback);
    await assert.rejects(post({ obj: { ...callback, amount_cents: 1 } }, signature), /signature/);
    await assert.rejects(post({ obj: { ...callback, order: { ...callback.order, id: 999 } } }, signature), /signature/);
  });

  it("rejects malformed JSON and payloads that do not match the transaction contract", async () => {
    await assert.rejects(provider().handleWebhook(new TextEncoder().encode("{not json"), "x"));
    await assert.rejects(provider().handleWebhook(new Uint8Array(), "x"));
    await assert.rejects(post({ obj: { ...callback, source_data: undefined } }, sign({ ...callback, source_data: undefined })));
    await assert.rejects(post({ obj: { ...callback, amount_cents: "lots" } }, sign({ ...callback, amount_cents: "lots" })));
  });

  it("acknowledges non-transaction callback types without applying them", async () => {
    await assert.rejects(post({ type: "TOKEN", obj: { token: "tok_x", order_id: "77" } }, null), (error: unknown) => error instanceof PaymobCallbackIgnored && error.reason === "unsupported_type");
    await assert.rejects(post({ type: "DELIVERY_STATUS", obj: {} }, null), PaymobCallbackIgnored);
  });

  it("does not treat a refund, void or capture child transaction as a new collection", async () => {
    const child = { ...callback, id: 56, has_parent_transaction: true };
    await assert.rejects(post({ type: "TRANSACTION", obj: child }), (error: unknown) => error instanceof PaymobCallbackIgnored && error.reason === "child_transaction");
  });

  it("an unsigned child transaction is rejected, not acknowledged", async () => {
    const child = { ...callback, id: 56, has_parent_transaction: true };
    await assert.rejects(post({ type: "TRANSACTION", obj: child }, null), (error: unknown) => !(error instanceof PaymobCallbackIgnored));
  });

  it("derives a distinct event id per transaction and status", async () => {
    const paid = await post({ obj: callback });
    const refunded = await post({ obj: { ...callback, is_refunded: true, refunded_amount_cents: 12500 } });
    const other = await post({ obj: { ...callback, id: 56 } });
    assert.equal(new Set([paid.providerEventId, refunded.providerEventId, other.providerEventId]).size, 3);
  });

  it("refunds stay unsupported and cannot be triggered through a callback", async () => {
    await assert.rejects(provider().refundPayment(), /not enabled/);
    await assert.rejects(provider().verifyPayment(), /authenticated callbacks/);
  });
});
