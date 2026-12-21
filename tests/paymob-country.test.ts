import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildPaymobIntention, normalizePaymobCountry } from "../lib/payments/providers/paymob-utils";

const base = { orderId: "order", orderNumber: "NX-ABCDEF123456", amount: "125.00", currency: "EGP", idempotencyKey: "key", items: [{ name: "Mug", description: "SKU-1", amount: "125.00", quantity: 1 }] };
const customer = (country: string) => ({ firstName: "Nora", lastName: "Ali", email: "nora@example.com", phone: "+201001234567", address: "10 Nile Street", city: "Cairo", country, postalCode: "11511" });
const countryOf = (country: string) => buildPaymobIntention({ ...base, customer: customer(country) }, 99).billing_data.country;

describe("Paymob billing country (Phase 5)", () => {
  it("maps the Arabic spelling of Egypt to EG", () => {
    assert.equal(normalizePaymobCountry("مصر"), "EG");
    assert.equal(countryOf("مصر"), "EG");
  });

  it("preserves the existing Egypt and EG behavior in any case", () => {
    for (const value of ["Egypt", "egypt", "EGYPT", "EG", "eg", "Eg"]) assert.equal(normalizePaymobCountry(value), "EG", value);
    assert.equal(countryOf("Egypt"), "EG");
    assert.equal(countryOf("EG"), "EG");
  });

  it("ignores harmless surrounding or doubled whitespace and invisible direction marks", () => {
    for (const value of ["  Egypt  ", "\tEG\n", " مصر ", "مصر\u200F", "\u200Fمصر", "\u202Bمصر\u202C", "\u00A0مصر\u00A0"]) assert.equal(normalizePaymobCountry(value), "EG", JSON.stringify(value));
  });

  it("never turns an unknown country into Egypt, and returns it exactly as stored", () => {
    for (const value of ["Saudi Arabia", "السعودية", "United States", "Egyptian", "Egypt Air", "مصر القديمة", "مصرية", "E G", "Eg ypt", "EGY", "", "  ", "Egypt2", "Sudan", "France"]) {
      assert.equal(normalizePaymobCountry(value), value, JSON.stringify(value));
      assert.notEqual(countryOf(value), "EG", JSON.stringify(value));
    }
  });

  it("only shapes the outgoing payload: the stored customer value is never modified", () => {
    const input = customer("مصر");
    const body = buildPaymobIntention({ ...base, customer: input }, 99);
    assert.equal(input.country, "مصر");
    assert.equal(body.billing_data.country, "EG");
  });
});
