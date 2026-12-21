// Phase 5: pure logic behind the Paymob return page and the order page's payment controls. No database, no framework.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { STALLED_INITIATION_MS, onlinePaymentView } from "../lib/payments/online-payment-action";
import { parseReturnReference } from "../lib/payments/return-reference";

const NOW = new Date("2026-12-05T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const pending = (over: Partial<Parameters<typeof onlinePaymentView>[1] & object> = {}) => ({ status: "PENDING", checkoutUrl: "https://accept.paymob.com/unifiedcheckout/?publicKey=p&clientSecret=c", providerPaymentId: "123", initiationStartedAt: ago(60_000), createdAt: ago(60_000), ...over });
const online = { status: "PENDING", paymentMethod: "ONLINE" };

describe("order page payment controls (onlinePaymentView)", () => {
  it("offers a retry after a failed attempt, as before", () => {
    assert.deepEqual(onlinePaymentView(online, pending({ status: "FAILED", checkoutUrl: null, providerPaymentId: null }), NOW), { action: "retry", awaitingConfirmation: false });
  });

  it("offers to resume an attempt that is waiting for the provider, and says it is awaiting confirmation", () => {
    const view = onlinePaymentView(online, pending(), NOW);
    assert.equal(view.action, "resume");
    assert.equal(view.awaitingConfirmation, true);
    assert.match(view.resumeUrl!, /^https:\/\/accept\.paymob\.com\/unifiedcheckout\//);
  });

  it("never offers a non-HTTPS or malformed resume address", () => {
    for (const checkoutUrl of ["http://accept.paymob.com/x", "javascript:alert(1)", "data:text/html,x", "//evil.example/x", "not a url", ""]) {
      const view = onlinePaymentView(online, pending({ checkoutUrl }), NOW);
      assert.notEqual(view.action, "resume", checkoutUrl);
      assert.equal(view.resumeUrl, undefined, checkoutUrl);
    }
  });

  it("a freshly claimed initiation just waits; a stalled one becomes retryable", () => {
    const fresh = pending({ checkoutUrl: null, providerPaymentId: null, initiationStartedAt: ago(30_000) });
    assert.deepEqual(onlinePaymentView(online, fresh, NOW), { action: "none", awaitingConfirmation: true });
    const stalled = pending({ checkoutUrl: null, providerPaymentId: null, initiationStartedAt: ago(STALLED_INITIATION_MS + 1) });
    assert.deepEqual(onlinePaymentView(online, stalled, NOW), { action: "retry", awaitingConfirmation: false });
    const neverClaimed = pending({ checkoutUrl: null, providerPaymentId: null, initiationStartedAt: null, createdAt: ago(STALLED_INITIATION_MS + 1) });
    assert.equal(onlinePaymentView(online, neverClaimed, NOW).action, "retry");
  });

  it("offers nothing once the payment is settled, or for a cancelled order, a cash order, or no payment", () => {
    for (const status of ["PAID", "AUTHORIZED", "REFUNDED", "PARTIALLY_REFUNDED"]) assert.deepEqual(onlinePaymentView(online, pending({ status }), NOW), { action: "none", awaitingConfirmation: false }, status);
    for (const order of [{ status: "CANCELLED", paymentMethod: "ONLINE" }, { status: "CONFIRMED", paymentMethod: "ONLINE" }, { status: "PENDING", paymentMethod: "COD" }]) assert.deepEqual(onlinePaymentView(order, pending({ status: "FAILED" }), NOW), { action: "none", awaitingConfirmation: false }, JSON.stringify(order));
    assert.deepEqual(onlinePaymentView(online, undefined, NOW), { action: "none", awaitingConfirmation: false });
  });
});

describe("a cancelled payment on a pending order (Phase 5.1)", () => {
  it("offers no retry and no resume, and says why", () => {
    for (const checkoutUrl of [null, "https://accept.paymob.com/unifiedcheckout/?publicKey=p&clientSecret=c"]) {
      assert.deepEqual(onlinePaymentView(online, pending({ status: "CANCELLED", checkoutUrl }), NOW), { action: "none", awaitingConfirmation: false, paymentCancelled: true });
    }
  });

  it("shows the cancellation notice only for that state", () => {
    for (const status of ["PENDING", "FAILED", "PAID", "AUTHORIZED", "REFUNDED", "PARTIALLY_REFUNDED"]) assert.equal(onlinePaymentView(online, pending({ status }), NOW).paymentCancelled, undefined, status);
    for (const order of [{ status: "CANCELLED", paymentMethod: "ONLINE" }, { status: "CONFIRMED", paymentMethod: "ONLINE" }, { status: "PENDING", paymentMethod: "COD" }]) assert.equal(onlinePaymentView(order, pending({ status: "CANCELLED" }), NOW).paymentCancelled, undefined, JSON.stringify(order));
  });

  it("is the only non-FAILED payment state that was ever eligible for retry: nothing but FAILED (and a stalled initiation) offers it", () => {
    for (const status of ["PAID", "AUTHORIZED", "REFUNDED", "PARTIALLY_REFUNDED", "CANCELLED"]) assert.notEqual(onlinePaymentView(online, pending({ status }), NOW).action, "retry", status);
  });
});

describe("Paymob return reference (parseReturnReference)", () => {
  it("reads Paymob's documented numeric `order` id", () => assert.deepEqual(parseReturnReference({ order: "378804", id: "1", success: "true" }), { kind: "provider-order", providerOrderId: "378804" }));
  it("reads a Nexora order number from `order` or `merchant_order_id`", () => {
    assert.deepEqual(parseReturnReference({ order: "NX-ABCDEF123456" }), { kind: "order-number", orderNumber: "NX-ABCDEF123456" });
    assert.deepEqual(parseReturnReference({ merchant_order_id: "NX-ABCDEF123456", order: "378804" }), { kind: "order-number", orderNumber: "NX-ABCDEF123456" });
  });
  it("no reference is its own case (the page then shows the latest online order, as before)", () => assert.deepEqual(parseReturnReference({ success: "true" }), { kind: "none" }));
  it("anything else is invalid and is never guessed into an order", () => {
    for (const order of ["", "abc", "NX-abcdef123456", "NX-ABCDEF12345", "NX-ABCDEF1234567", "12 34", "1".repeat(19), "-1", "1e5", "0x10", "1;2", "../x", " 123", "123 "]) assert.deepEqual(parseReturnReference({ order }), { kind: "invalid" }, JSON.stringify(order));
    assert.deepEqual(parseReturnReference({ order: ["1", "2"] }), { kind: "invalid" });
    assert.deepEqual(parseReturnReference({ merchant_order_id: ["NX-ABCDEF123456"] }), { kind: "invalid" });
  });
});

describe("the order page renders those states (source guard)", () => {
  const page = readFileSync(path.resolve(__dirname, "../app/(root)/order/[id]/page.tsx"), "utf-8");

  it("shows the cancellation notice only for paymentCancelled, and the retry form only for the retry action", () => {
    assert.match(page, /online\.paymentCancelled \? <p[^>]*>\{t\.paymobPaymentCancelled\}<\/p> : null/);
    assert.match(page, /online\.action === "retry" \? <form action=\{retryPaymobPaymentAction\}>/);
    assert.equal((page.match(/retryPaymobPaymentAction/g) ?? []).length, 2, "imported once, used once");
    assert.doesNotMatch(page, /payment\?\.status === "CANCELLED"[^;]*retry/i);
  });

  it("both languages carry every string the page uses for these states", () => {
    for (const lang of ["en", "ar"]) {
      const dictionary = readFileSync(path.resolve(__dirname, `../lib/i18n-dictionaries/${lang}.ts`), "utf-8");
      for (const key of ["paymobAwaitingConfirmation", "continuePaymobPayment", "paymobPaymentCancelled", "retryPaymob"]) assert.match(dictionary, new RegExp(`^\\s*${key}: "`, "m"), `${lang}.${key}`);
    }
  });
});
