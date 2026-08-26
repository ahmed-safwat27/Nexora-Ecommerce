import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  calculateCartTotals,
  FREE_SHIPPING_THRESHOLD,
  SHIPPING_PRICE,
} from "../lib/constants/cart";

describe("calculateCartTotals", () => {
  it("does not charge shipping or tax for an empty cart", () => {
    assert.deepEqual(calculateCartTotals([]), {
      itemsPrice: "0.00",
      shippingPrice: "0.00",
      taxPrice: "0.00",
      totalPrice: "0.00",
    });
  });

  it("charges shipping below the free-shipping threshold", () => {
    const totals = calculateCartTotals([{ price: "500.00", quantity: 2 }]);

    assert.equal(totals.itemsPrice, "1000.00");
    assert.equal(totals.shippingPrice, SHIPPING_PRICE);
    assert.equal(totals.taxPrice, "0.00");
    assert.equal(totals.totalPrice, "1075.00");
  });

  it("provides free shipping at the threshold", () => {
    const totals = calculateCartTotals([
      { price: FREE_SHIPPING_THRESHOLD, quantity: 1 },
    ]);

    assert.equal(totals.shippingPrice, "0.00");
    assert.equal(totals.totalPrice, FREE_SHIPPING_THRESHOLD);
  });

  it("keeps fractional prices in integer-cent calculations", () => {
    const totals = calculateCartTotals([{ price: "0.10", quantity: 3 }]);

    assert.equal(totals.itemsPrice, "0.30");
    assert.equal(totals.taxPrice, "0.00");
    assert.equal(totals.totalPrice, "75.30");
  });
});
