import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  canTransitionOrderStatus,
  ORDER_STATUSES,
  canTransitionPaymentStatus,
} from "../lib/order-utils";

describe("order status transitions", () => {
  it("allows the supported fulfilment path", () => {
    assert.equal(canTransitionOrderStatus("PENDING", "CONFIRMED"), true);
    assert.equal(canTransitionOrderStatus("CONFIRMED", "PROCESSING"), true);
    assert.equal(canTransitionOrderStatus("PROCESSING", "SHIPPED"), true);
    assert.equal(canTransitionOrderStatus("SHIPPED", "DELIVERED"), true);
  });

  it("allows cancellation only before shipment", () => {
    assert.equal(canTransitionOrderStatus("PENDING", "CANCELLED"), true);
    assert.equal(canTransitionOrderStatus("CONFIRMED", "CANCELLED"), true);
    assert.equal(canTransitionOrderStatus("PROCESSING", "CANCELLED"), true);
    assert.equal(canTransitionOrderStatus("SHIPPED", "CANCELLED"), false);
  });

  it("does not reopen final orders or skip fulfilment stages", () => {
    assert.equal(canTransitionOrderStatus("DELIVERED", "PROCESSING"), false);
    assert.equal(canTransitionOrderStatus("CANCELLED", "PENDING"), false);
    assert.equal(canTransitionOrderStatus("PENDING", "DELIVERED"), false);
  });

  it("recognizes an unchanged status as an idempotent update", () => {
    for (const status of ORDER_STATUSES) {
      assert.equal(canTransitionOrderStatus(status, status), true);
    }
  });
});


describe("payment status transitions", () => {
  it("separates financial transitions from fulfilment", () => {
    assert.equal(canTransitionPaymentStatus("PENDING", "PAID"), true);
    assert.equal(canTransitionPaymentStatus("PAID", "REFUNDED"), true);
    assert.equal(canTransitionPaymentStatus("REFUNDED", "PENDING"), false);
    assert.equal(canTransitionPaymentStatus("FAILED", "PENDING"), true);
  });

  it("allows every PENDING outcome of a Paymob attempt", () => {
    assert.equal(canTransitionPaymentStatus("PENDING", "PAID"), true);
    assert.equal(canTransitionPaymentStatus("PENDING", "FAILED"), true);
    assert.equal(canTransitionPaymentStatus("PENDING", "CANCELLED"), true);
  });

  it("treats a repeated terminal status as an idempotent no-op, not a transition", () => {
    // A duplicate PAID/FAILED webhook re-delivering the same status is not a
    // "next" transition at all — it's the same status again, which the
    // idempotent identity case already allows. The event-processing layer
    // additionally de-duplicates by provider event id before this is ever
    // evaluated as a transition.
    assert.equal(canTransitionPaymentStatus("PAID", "PAID"), true);
    assert.equal(canTransitionPaymentStatus("FAILED", "FAILED"), true);
  });

  it("never regresses a captured payment back to an earlier or failed state", () => {
    assert.equal(canTransitionPaymentStatus("PAID", "FAILED"), false);
    assert.equal(canTransitionPaymentStatus("PAID", "PENDING"), false);
    assert.equal(canTransitionPaymentStatus("PAID", "CANCELLED"), false);
  });
});
