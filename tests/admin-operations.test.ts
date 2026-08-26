import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { calculateAdjustedStock } from "../lib/admin/inventory";
import { analyticsStart, averageOrderValue, parseAnalyticsRange } from "../lib/admin/analytics";
import { adminCouponSchema, inventoryAdjustmentSchema } from "../lib/validators";
describe("admin operation rules", () => {
  it("applies positive and negative inventory deltas without allowing negative stock", () => { assert.equal(calculateAdjustedStock(10, 5), 15); assert.equal(calculateAdjustedStock(10, -2), 8); assert.throws(() => calculateAdjustedStock(1, -2)); assert.throws(() => calculateAdjustedStock(1, 0)); });
  it("validates controlled inventory adjustments", () => { const base={variantId:"550e8400-e29b-41d4-a716-446655440000",adjustment:"5",reason:"RESTOCK"}; assert.equal(inventoryAdjustmentSchema.safeParse(base).success,true); assert.equal(inventoryAdjustmentSchema.safeParse({...base,adjustment:"0"}).success,false); assert.equal(inventoryAdjustmentSchema.safeParse({...base,reason:"INVENTED"}).success,false); });
  it("validates coupon percentages, dates, and limits", () => { const base={code:"save10",type:"PERCENTAGE",value:"10.00",minimumSubtotal:"0.00",startsAt:"2027-01-01",expiresAt:"2027-02-01",usageLimit:"10",isActive:true}; assert.equal(adminCouponSchema.safeParse(base).success,true); assert.equal(adminCouponSchema.safeParse({...base,value:"101.00"}).success,false); assert.equal(adminCouponSchema.safeParse({...base,expiresAt:"2026-01-01"}).success,false); });
  it("normalizes analytics ranges and zero-data AOV", () => { assert.equal(parseAnalyticsRange("7"),7); assert.equal(parseAnalyticsRange("999"),30); assert.equal(analyticsStart(7,new Date("2026-08-15T12:00:00Z")).toISOString(),"2026-08-09T00:00:00.000Z"); assert.equal(averageOrderValue(0,0),0); assert.equal(averageOrderValue(1001,2),501); });
});
