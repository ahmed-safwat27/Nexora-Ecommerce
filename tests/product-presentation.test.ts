import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getAvailability, getDefaultVariant, getProductPriceLabel, isNewProduct } from "../lib/product-presentation";
import type { Product } from "../lib/validators";

type Variant = Product["variants"][number];
const variant = (overrides: Partial<Variant> = {}): Variant => ({ id: "11111111-1111-4111-8111-111111111111", sku: "NX-01", name: "Default", size: null, color: null, price: "40.00", compareAtPrice: null, stock: 8, status: "ACTIVE", isDefault: true, ...overrides });

describe("product presentation", () => {
  it("uses truthful customer-facing availability bands", () => {
    assert.deepEqual(getAvailability(0), { label: "Out of stock", tone: "unavailable" });
    assert.deepEqual(getAvailability(3), { label: "Low stock", tone: "warning" });
    assert.deepEqual(getAvailability(20), { label: "In stock", tone: "available" });
  });
  it("selects only an active default variant", () => {
    const archived = variant({ status: "ARCHIVED", isDefault: true });
    const active = variant({ id: "22222222-2222-4222-8222-222222222222", sku: "NX-02", isDefault: false });
    assert.equal(getDefaultVariant([archived, active])?.id, active.id);
  });
  it("prefers a purchasable option over a sold-out default", () => {
    const soldOut = variant({ stock: 0 });
    const available = variant({ id: "22222222-2222-4222-8222-222222222222", sku: "NX-02", isDefault: false });
    assert.equal(getDefaultVariant([soldOut, available])?.id, available.id);
  });
  it("presents the lowest active price and indicates a price range", () => {
    assert.deepEqual(getProductPriceLabel([variant(), variant({ id: "22222222-2222-4222-8222-222222222222", sku: "NX-02", price: "55.00", isDefault: false })]), { price: "40.00", compareAtPrice: null, varies: true });
  });
  it("does not advertise an unavailable option as the starting price", () => {
    const soldOut = variant({ price: "20.00", stock: 0 });
    const available = variant({ id: "22222222-2222-4222-8222-222222222222", sku: "NX-02", price: "45.00", isDefault: false });
    assert.equal(getProductPriceLabel([soldOut, available])?.price, "45.00");
  });
  it("badges a product as NEW only within the 5-day window", () => {
    const now = Date.now();
    assert.equal(isNewProduct(new Date(now)), true);
    assert.equal(isNewProduct(new Date(now - 4 * 24 * 60 * 60 * 1000)), true);
    assert.equal(isNewProduct(new Date(now - 6 * 24 * 60 * 60 * 1000)), false);
    assert.equal(isNewProduct(new Date(now - 30 * 24 * 60 * 60 * 1000)), false);
  });
});
