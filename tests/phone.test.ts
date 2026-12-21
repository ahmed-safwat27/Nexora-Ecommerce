import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { normalizePhoneInput, PHONE_PATTERN } from "../lib/phone";
import { checkoutSchema, shippingAddressSchema } from "../lib/validators";

const base = {
  fullName: "Nora Ali",
  address: "12 Tahrir St",
  city: "Cairo",
  postalCode: "11511",
  country: "Egypt",
};
const checkout = (phone: string) => ({
  ...base,
  phone,
  paymentMethod: "COD",
  shippingMethod: "STANDARD",
  checkoutKey: "11111111-1111-4111-8111-111111111111",
});

describe("4C phone normalization: digit systems", () => {
  it("leaves plain ASCII numbers exactly as they are", () => {
    for (const phone of ["01001234567", "+201001234567", "+20 100 123 4567", "(02) 2575-1234", "0100-123-4567"]) {
      assert.equal(normalizePhoneInput(phone), phone);
    }
  });

  it("converts Arabic-Indic digits (٠-٩) one for one", () => {
    assert.equal(normalizePhoneInput("٠١٢٣٤٥٦٧٨٩"), "0123456789");
    assert.equal(normalizePhoneInput("٠١٠٠١٢٣٤٥٦٧"), "01001234567");
  });

  it("converts Eastern Arabic / Persian digits (۰-۹) one for one", () => {
    assert.equal(normalizePhoneInput("۰۱۲۳۴۵۶۷۸۹"), "0123456789");
    assert.equal(normalizePhoneInput("۰۱۰۰۱۲۳۴۵۶۷"), "01001234567");
  });

  it("handles every digit of each system, and the two systems do not collide", () => {
    for (let d = 0; d <= 9; d += 1) {
      assert.equal(normalizePhoneInput(String.fromCharCode(0x0660 + d)), String(d));
      assert.equal(normalizePhoneInput(String.fromCharCode(0x06f0 + d)), String(d));
    }
    // Arabic-Indic 4,5,6 differ from Persian 4,5,6 in shape but map to the same digits.
    assert.equal(normalizePhoneInput("٤٥٦"), "456");
    assert.equal(normalizePhoneInput("۴۵۶"), "456");
  });

  it("handles mixed digit systems in one number", () => {
    assert.equal(normalizePhoneInput("01٠٠١2۳45۶7"), "01001234567");
    assert.equal(normalizePhoneInput("+٢٠ 100 ١٢٣ ۴۵۶۷"), "+20 100 123 4567");
  });
});

describe("4C phone normalization: nothing else about the number changes", () => {
  it("preserves leading zeroes", () => {
    assert.equal(normalizePhoneInput("٠١٠٠"), "0100");
    assert.equal(normalizePhoneInput("00201001234567"), "00201001234567", "'00' is not rewritten to '+'");
    assert.equal(normalizePhoneInput("٠٠٢٠١٠٠١٢٣٤٥٦٧"), "00201001234567");
  });

  it("preserves a leading + and does not invent or add a country code", () => {
    assert.equal(normalizePhoneInput("+٢٠١٠٠١٢٣٤٥٦٧"), "+201001234567");
    assert.equal(normalizePhoneInput("01001234567"), "01001234567", "no +20 is added");
    assert.equal(normalizePhoneInput("+44 20 7946 0958"), "+44 20 7946 0958", "other countries untouched");
  });

  it("preserves the customer's own spaces, parentheses and hyphens exactly (no reformatting)", () => {
    assert.equal(normalizePhoneInput("(٠٢) ٢٥٧٥-١٢٣٤"), "(02) 2575-1234");
    assert.equal(normalizePhoneInput("0100  123   4567"), "0100  123   4567", "spacing is not collapsed");
    assert.equal(normalizePhoneInput(" 0100 "), " 0100 ", "surrounding spaces are left for the validator to trim");
  });

  it("removes invisible direction marks that Arabic keyboards and pastes add, without touching the digits", () => {
    assert.equal(normalizePhoneInput("\u200F+٢٠١٠٠١٢٣٤٥٦٧\u200E"), "+201001234567");
    assert.equal(normalizePhoneInput("\u202A0100\u202C \u2066123\u2069 4567"), "0100 123 4567");
    assert.equal(normalizePhoneInput("\u061C٠١٠٠\u061C"), "0100");
  });

  it("turns non-breaking spaces into ordinary spaces", () => {
    assert.equal(normalizePhoneInput("0100\u00A0123\u202F4567"), "0100 123 4567");
  });

  it("leaves invalid characters in place so validation can reject them (no silent stripping)", () => {
    assert.equal(normalizePhoneInput("0100abc4567"), "0100abc4567");
    assert.equal(normalizePhoneInput("٠١٠٠x٤٥٦٧"), "0100x4567");
    assert.equal(normalizePhoneInput("0100.123.4567"), "0100.123.4567");
    assert.equal(normalizePhoneInput("+٢٠-١٠٠#"), "+20-100#");
  });

  it("is idempotent and handles the empty string", () => {
    for (const input of ["", "٠١٠٠١٢٣٤٥٦٧", "+20 100", "abc"]) {
      assert.equal(normalizePhoneInput(normalizePhoneInput(input)), normalizePhoneInput(input));
    }
    assert.equal(normalizePhoneInput(""), "");
  });
});

describe("4C phone normalization: server-side validation stays authoritative", () => {
  it("checkout accepts localized digits and PERSISTS the ASCII form", () => {
    const parsed = checkoutSchema.safeParse(checkout("٠١٠٠١٢٣٤٥٦٧"));
    assert.ok(parsed.success);
    assert.equal(parsed.data.phone, "01001234567");
    const persian = checkoutSchema.safeParse(checkout("+۲۰ ۱۰۰ ۱۲۳ ۴۵۶۷"));
    assert.ok(persian.success);
    assert.equal(persian.data.phone, "+20 100 123 4567");
    const mixed = checkoutSchema.safeParse(checkout("\u200F٠١٠٠۱۲۳٤٥٦٧"));
    assert.ok(mixed.success);
    assert.equal(mixed.data.phone, "01001234567");
  });

  it("the shared address schema (profile, saved address, order snapshot) normalizes identically", () => {
    const parsed = shippingAddressSchema.safeParse({ ...base, phone: "٠١٠٠١٢٣٤٥٦٧" });
    assert.ok(parsed.success);
    assert.equal(parsed.data.phone, "01001234567");
    assert.ok(shippingAddressSchema.safeParse(base).success, "phone is still optional there");
  });

  it("an already-ASCII number is unchanged, so existing saved addresses and orders keep working", () => {
    for (const phone of ["01001234567", "+201001234567", "+20 100 123 4567", "(02) 2575-1234"]) {
      const parsed = checkoutSchema.safeParse(checkout(phone));
      assert.ok(parsed.success, phone);
      assert.equal(parsed.data.phone, phone);
    }
  });

  it("still rejects invalid characters, too-short and too-long numbers, with the same messages", () => {
    const messageFor = (phone: string) => {
      const parsed = checkoutSchema.safeParse(checkout(phone));
      assert.equal(parsed.success, false, phone);
      return parsed.success ? "" : parsed.error.flatten().fieldErrors.phone?.[0];
    };
    assert.equal(messageFor("0100abc4567"), "Enter a valid phone number");
    assert.equal(messageFor("٠١٠٠x٤٥٦٧٨"), "Enter a valid phone number");
    assert.equal(messageFor("12345"), "Phone number is required");
    assert.equal(messageFor("٠١٢"), "Phone number is required");
    assert.equal(messageFor(""), "Phone number is required");
    assert.equal(messageFor("1".repeat(21)), "Too big: expected string to have <=20 characters");
    assert.equal(messageFor("+٢٠-١٠٠#٠١٢٣٤٥"), "Enter a valid phone number");
  });

  it("validation runs on the normalized value: a pure-direction-mark number counts as empty", () => {
    const parsed = checkoutSchema.safeParse(checkout("\u200F\u200E\u200F\u200E\u200F\u200E\u200F\u200E\u200F\u200E"));
    assert.equal(parsed.success, false);
  });

  it("the accepted shape itself is unchanged (ASCII digits, optional +, spaces, parentheses, hyphens)", () => {
    assert.match("+20 (100) 123-4567", PHONE_PATTERN);
    assert.doesNotMatch("٠١٠٠١٢٣٤٥٦٧", PHONE_PATTERN, "the pattern itself stays ASCII-only; normalization happens first");
    assert.doesNotMatch("0100.123", PHONE_PATTERN);
    assert.doesNotMatch("++2010", PHONE_PATTERN);
  });
});
