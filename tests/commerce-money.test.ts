import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { calculateCommerceSummary, calculateSubtotal, centsToMoney, moneyToCents, validateCoupon, type CouponRule } from "../lib/commerce/money";
const coupon = (overrides: Partial<CouponRule> = {}): CouponRule => ({ code: "SAVE10", type: "PERCENTAGE", value: "10.00", minimumSubtotal: "20.00", startsAt: null, expiresAt: null, usageLimit: 10, usedCount: 0, isActive: true, ...overrides });
describe("commerce money", () => {
  it("converts money to integer cents without floating point arithmetic", () => { assert.equal(moneyToCents("10.09"), 1009); assert.equal(centsToMoney(1009), "10.09"); assert.throws(() => moneyToCents("1.999")); });
  it("calculates subtotal, shipping, explicit zero tax, and total", () => { const result = calculateCommerceSummary([{ unitPrice: "500.00", quantity: 2 }]); assert.deepEqual(result, { currency: "EGP", subtotal: "1000.00", discountPrice: "0.00", shippingPrice: "75.00", taxPrice: "0.00", totalPrice: "1075.00", couponCode: null, couponError: null }); });
  it("grants free shipping at the authoritative threshold", () => { assert.equal(calculateCommerceSummary([{ unitPrice: "1500.00", quantity: 1 }]).shippingPrice, "0.00"); });
  it("rejects invalid quantities", () => { assert.throws(() => calculateSubtotal([{ unitPrice: "10.00", quantity: 0 }])); });
  it("calculates percentage and fixed discounts once", () => { assert.equal(calculateCommerceSummary([{ unitPrice: "100.00", quantity: 1 }], coupon()).discountPrice, "10.00"); assert.equal(calculateCommerceSummary([{ unitPrice: "100.00", quantity: 1 }], coupon({ type: "FIXED", value: "15.00" })).discountPrice, "15.00"); });
  it("validates coupon dates, status, minimum, and usage limits", () => { const now = new Date("2026-08-15T12:00:00Z"); assert.equal(validateCoupon(coupon(), 3000, now).valid, true); for (const rule of [coupon({ isActive: false }), coupon({ startsAt: new Date("2026-08-16") }), coupon({ expiresAt: new Date("2026-08-14") }), coupon({ usedCount: 10 })]) assert.equal(validateCoupon(rule, 3000, now).valid, false); assert.equal(validateCoupon(coupon(), 1000, now).valid, false); });
  it("never discounts below zero", () => { const result = calculateCommerceSummary([{ unitPrice: "10.00", quantity: 1 }], coupon({ type: "FIXED", value: "500.00", minimumSubtotal: "0.00" })); assert.equal(result.discountPrice, "10.00"); assert.equal(result.totalPrice, "75.00"); });
});
