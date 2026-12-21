// Phase 5.1: callback integrity. Paymob signs 20 fields of a transaction callback and NOTHING else. Any value outside
// that list can be changed by whoever delivers the request without invalidating the signature, so none of them may
// decide what happens to money. These tests prove which fields are signed, which are not, and that the provider only
// lets signed fields drive a decision. They run without a database.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { PaymobProvider } from "../lib/payments/providers/paymob";
import { PAYMOB_HMAC_FIELDS, PaymobCallbackIgnored, canonicalPaymobHmac, mapPaymobStatus, nestedValue, verifyPaymobHmac } from "../lib/payments/providers/paymob-utils";

const SECRET = "fixture-hmac-secret";
const INTEGRATION = 99;
const sign = (value: unknown) => createHmac("sha512", SECRET).update(canonicalPaymobHmac(value)).digest("hex");
const base = () => ({ amount_cents: 12500, created_at: "2026-12-05T10:00:00.000000", currency: "EGP", error_occured: false, has_parent_transaction: false, id: 55, integration_id: INTEGRATION, is_3d_secure: true, is_auth: false, is_capture: false, is_refunded: false, is_standalone_payment: true, is_voided: false, order: { id: 77, merchant_order_id: "NX-ABCDEF123456", amount_cents: 12500, paid_amount_cents: 12500 }, owner: 1, pending: false, source_data: { pan: "2346", sub_type: "MasterCard", type: "card" }, success: true, refunded_amount_cents: null as unknown, is_captured: false, captured_amount: null as unknown, special_reference: "NX-ABCDEF123456", extras: { nexora_order_number: "NX-ABCDEF123456" } });
const provider = (integrationId = INTEGRATION) => new PaymobProvider({ baseUrl: "https://accept.paymob.test", secretKey: "sk_fixture", publicKey: "pk_fixture", hmacSecret: SECRET, integrationId });
const deliver = (obj: unknown, signature: string | null = sign(obj), p = provider(), type = "TRANSACTION") => p.handleWebhook(new TextEncoder().encode(JSON.stringify({ type, obj })), signature);
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const read = (file: string) => readFileSync(path.resolve(__dirname, "..", file), "utf8");

describe("which callback fields Paymob's HMAC actually protects", () => {
  it("changing ANY one of the 20 signed fields invalidates the signature", () => {
    const original = base();
    const signature = sign(original);
    for (const field of PAYMOB_HMAC_FIELDS) {
      const tampered = clone(original) as Record<string, unknown>;
      const [head, tail] = field.split(".");
      const target = (tail ? tampered[head] : tampered) as Record<string, unknown>;
      const key = tail ?? head;
      const value = target[key];
      target[key] = typeof value === "boolean" ? !value : typeof value === "number" ? value + 1 : `${value}x`;
      assert.equal(verifyPaymobHmac(tampered, signature, SECRET), false, `${field} must be signed`);
    }
  });

  it("changing the UNSIGNED fields leaves the signature valid, so they can never be trusted", () => {
    const original = base();
    const signature = sign(original);
    const unsigned: Array<[string, (value: ReturnType<typeof base>) => void]> = [
      ["refunded_amount_cents", (v) => { v.refunded_amount_cents = 12500; }],
      ["refunded_amount_cents (garbage)", (v) => { v.refunded_amount_cents = "everything"; }],
      ["order.merchant_order_id", (v) => { v.order.merchant_order_id = "NX-000000000000"; }],
      ["special_reference", (v) => { v.special_reference = "NX-000000000000"; }],
      ["extras.nexora_order_number", (v) => { v.extras.nexora_order_number = "NX-000000000000"; }],
      ["order.amount_cents", (v) => { v.order.amount_cents = 1; }],
      ["order.paid_amount_cents", (v) => { v.order.paid_amount_cents = 1; }],
      ["is_captured", (v) => { v.is_captured = true; }],
      ["captured_amount", (v) => { v.captured_amount = 12500; }],
    ];
    for (const [name, mutate] of unsigned) {
      const tampered = clone(original);
      mutate(tampered);
      assert.equal(verifyPaymobHmac(tampered, signature, SECRET), true, `${name} is NOT covered by the HMAC`);
      assert.equal(sign(tampered), signature, name);
    }
  });

  it("none of the unsigned fields is in the documented field list", () => {
    for (const field of ["refunded_amount_cents", "order.merchant_order_id", "special_reference", "extras.nexora_order_number", "is_captured", "captured_amount", "order.amount_cents", "order.paid_amount_cents", "type"]) assert.equal((PAYMOB_HMAC_FIELDS as readonly string[]).includes(field), false, field);
  });

  it("the provider reads only signed fields to decide anything (the envelope `type` can only make it ignore)", () => {
    const providerCode = code(read("lib/payments/providers/paymob.ts"));
    const handler = providerCode.slice(providerCode.indexOf("async handleWebhook"), providerCode.indexOf("async refundPayment"));
    const read1 = [...handler.matchAll(/nestedValue\((?:obj|parsed), "([^"]+)"\)/g)].map((match) => match[1]);
    assert.ok(read1.length >= 6, "the handler reads its fields through nestedValue");
    const allowed = new Set<string>([...PAYMOB_HMAC_FIELDS, "type", "obj"]);
    for (const field of read1) assert.ok(allowed.has(field), `handleWebhook reads "${field}", which Paymob does not sign`);
    const utils = code(read("lib/payments/providers/paymob-utils.ts"));
    const mapper = utils.slice(utils.indexOf("export function mapPaymobStatus"), utils.indexOf("export function buildPaymobIntention"));
    const read2 = [...mapper.matchAll(/obj\.([a-z_0-9]+)/g)].map((match) => match[1]);
    assert.ok(read2.length >= 5);
    for (const field of read2) assert.ok(allowed.has(field), `mapPaymobStatus reads "${field}", which Paymob does not sign`);
  });

  it("no decision code mentions an unsigned field by name", () => {
    const decisions = [code(read("lib/payments/events.ts")), code(read("lib/payments/providers/paymob.ts"))];
    const mapperSource = code(read("lib/payments/providers/paymob-utils.ts"));
    decisions.push(mapperSource.slice(mapperSource.indexOf("export function mapPaymobStatus"), mapperSource.indexOf("export function buildPaymobIntention")));
    for (const source of decisions) for (const name of ["refunded_amount_cents", "captured_amount", "is_captured", "merchant_order_id", "special_reference", "nexora_order_number", "orderReference"]) assert.equal(source.includes(name), false, `${name} must not drive a financial decision`);
  });
});

describe("the trust boundary for refund statuses", () => {
  it("the Paymob adapter never emits REFUNDED or PARTIALLY_REFUNDED: it has no authenticated source for how much was refunded", () => {
    for (const file of ["lib/payments/providers/paymob.ts", "lib/payments/providers/paymob-utils.ts"]) {
      const source = code(read(file));
      assert.doesNotMatch(source, /["'`](REFUNDED|PARTIALLY_REFUNDED)["'`]/, file);
    }
  });

  it("no admin or checkout action writes a refund status directly (only a trusted adapter event, via the processor, can)", () => {
    const writers = ["lib/actions/admin.actions.ts", "lib/actions/order.actions.ts"].map((file) => code(read(file))).join("\n");
    assert.doesNotMatch(writers, /status:\s*["'`](REFUNDED|PARTIALLY_REFUNDED)["'`]/);
  });
});

describe("Finding A: an unsigned refund amount cannot classify a refund", () => {
  const refundCallback = (over: Record<string, unknown> = {}) => ({ ...base(), is_refunded: true, ...over });

  it("a callback whose ONLY change is refunded_amount_cents keeps a valid signature and yields the identical event", async () => {
    const original = refundCallback({ refunded_amount_cents: 2500 });
    const signature = sign(original);
    const events = [];
    for (const amount of [2500, 12500, 99999999, 0, null, "12500", -1, "x", undefined]) {
      const tampered = refundCallback({ refunded_amount_cents: amount });
      assert.equal(verifyPaymobHmac(tampered, signature, SECRET), true, `HMAC still matches for ${String(amount)}`);
      events.push(await deliver(tampered, signature));
    }
    assert.equal(new Set(events.map((event) => JSON.stringify(event))).size, 1, "the classification does not depend on the unsigned amount");
    assert.equal(events[0].status, "REFUND_REPORTED");
  });

  it("a refund is never classified REFUNDED or PARTIALLY_REFUNDED by this provider, whatever the amount claims", () => {
    for (const amount of [0, 1, 12499, 12500, 12501, 99999999, null, undefined, "12500", "", "abc", -5, 1.5, true, {}, []]) {
      const status = mapPaymobStatus(refundCallback({ refunded_amount_cents: amount }));
      assert.equal(status, "REFUND_REPORTED", String(amount));
    }
    assert.equal(mapPaymobStatus(refundCallback({ amount_cents: 0 })), "REFUND_REPORTED");
  });

  it("the event id does not include the unsigned amount, so a retried or altered delivery is the same event", async () => {
    const a = await deliver(refundCallback({ refunded_amount_cents: 100 }));
    const b = await deliver(refundCallback({ refunded_amount_cents: 12500 }));
    assert.equal(a.providerEventId, "transaction:55:REFUND_REPORTED");
    assert.equal(b.providerEventId, a.providerEventId);
  });

  it("a refund-unrelated callback is unaffected by a junk refunded_amount_cents", async () => {
    const event = await deliver({ ...base(), refunded_amount_cents: 999999 });
    assert.equal(event.status, "PAID");
  });

  it("voids are still read from the SIGNED is_voided flag", () => {
    assert.equal(mapPaymobStatus({ ...base(), is_voided: true }), "CANCELLED");
  });
});

describe("Finding B: the unsigned merchant reference is not part of the authenticated event", () => {
  it("the verified event carries no order reference at all, whatever the unsigned fields say", async () => {
    for (const reference of ["NX-ABCDEF123456", "NX-000000000000", "../../etc", "", null]) {
      const obj = base();
      obj.order.merchant_order_id = reference as string;
      obj.special_reference = reference as string;
      obj.extras.nexora_order_number = reference as string;
      const event = await deliver(obj, sign(base()));
      assert.equal("orderReference" in event, false);
      assert.deepEqual(Object.keys(event).sort(), ["amountCents", "currency", "providerEventId", "providerPaymentId", "status"]);
      assert.equal(event.providerPaymentId, "77", "correlation is the signed Paymob order id");
    }
  });
});

describe("Finding C: the signed integration id must be Nexora's", () => {
  it("accepts a matching integration id, as a number or as a numeric string", async () => {
    assert.equal((await deliver(base())).status, "PAID");
    const asString = { ...base(), integration_id: String(INTEGRATION) };
    assert.equal((await deliver(asString)).status, "PAID");
  });

  it("refuses to apply a validly signed callback for another integration, and reports identifiers only", async () => {
    const foreign = { ...base(), integration_id: 4242 };
    await assert.rejects(deliver(foreign), (error: unknown) => {
      assert.ok(error instanceof PaymobCallbackIgnored);
      assert.equal(error.reason, "integration_mismatch");
      assert.deepEqual(error.details, { providerPaymentId: "77", transactionId: "55", receivedIntegrationId: "4242", expectedIntegrationId: String(INTEGRATION) });
      return true;
    });
  });

  it("a missing, empty, non-numeric or extra-digit integration id never matches", async () => {
    for (const integration of [undefined, null, "", "abc", "990", "99.0", "099", 100, 98, 0, -99, "99 "]) {
      const obj = { ...base(), integration_id: integration } as Record<string, unknown>;
      // Signed correctly with the value as sent, so only the integration comparison (or the schema) can stop it.
      await assert.rejects(deliver(obj), () => true, `integration_id=${JSON.stringify(integration)} must never produce an applicable event`);
    }
  });

  it("the integration check happens only after the signature is verified", async () => {
    const foreign = { ...base(), integration_id: 4242 };
    await assert.rejects(deliver(foreign, "0".repeat(128)), (error: unknown) => error instanceof Error && !(error instanceof PaymobCallbackIgnored) && /signature/i.test(error.message), "an unsigned foreign callback is a rejection, not an acknowledgement");
    await assert.rejects(deliver(foreign, null), (error: unknown) => !(error instanceof PaymobCallbackIgnored));
  });

  it("tampering with integration_id after signing is a signature failure", async () => {
    const original = base();
    const signature = sign(original);
    await assert.rejects(deliver({ ...original, integration_id: 4242 }, signature), (error: unknown) => error instanceof Error && !(error instanceof PaymobCallbackIgnored) && /signature/i.test(error.message));
  });
});

describe("child transactions (refund, void, capture): what is acknowledged and what is reported", () => {
  it("an authenticated child transaction is not applied and carries identifiers for reconciliation", async () => {
    await assert.rejects(deliver({ ...base(), id: 56, has_parent_transaction: true }), (error: unknown) => {
      assert.ok(error instanceof PaymobCallbackIgnored);
      assert.equal(error.reason, "child_transaction");
      assert.deepEqual(error.details, { providerPaymentId: "77", transactionId: "56" });
      return true;
    });
  });

  it("an unauthenticated child transaction is rejected, never acknowledged", async () => {
    await assert.rejects(deliver({ ...base(), has_parent_transaction: true }, null), (error: unknown) => !(error instanceof PaymobCallbackIgnored));
  });

  it("the envelope type is the one unsigned decision input, and it can only cause an acknowledgement", async () => {
    await assert.rejects(deliver(base(), null, provider(), "TOKEN"), (error: unknown) => error instanceof PaymobCallbackIgnored && error.reason === "unsupported_type");
    assert.equal(nestedValue({ type: "TOKEN" }, "type"), "TOKEN");
  });
});
