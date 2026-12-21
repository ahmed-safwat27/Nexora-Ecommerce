import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { decideLocation, NO_LOCATION, readLocationFields, type StoredLocation } from "../lib/addresses/location";
import { toAddressView, toShippingAddress, type AddressRow } from "../lib/addresses/mapping";
import {
  addressFormReducer,
  firstInvalidAddressField,
  initialAddressFormValues,
} from "../lib/addresses/form-state";
import { getTranslations } from "../lib/i18n";
import { addressBookSchema, addressIdSchema, MAX_ADDRESSES_PER_USER, shippingAddressSchema } from "../lib/validators";

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

const STORED: StoredLocation = { latitude: 30.0444, longitude: 31.2357, formattedAddress: "12 Tahrir St, Giza", placeId: "place-1" };
const TEXT = { address: "12 Tahrir St", city: "Cairo" };

describe("4D readLocationFields: what the submitting form says about the map pin", () => {
  it("absent: a form with no map fields at all (the profile form)", () => {
    assert.deepEqual(readLocationFields(form({ address: "x" })), { state: "absent" });
  });

  it("empty: map fields present but blank (the customer removed the pin, or never set one)", () => {
    assert.deepEqual(readLocationFields(form({ latitude: "", longitude: "" })), { state: "empty" });
    assert.deepEqual(readLocationFields(form({ latitude: "  ", longitude: " ", formattedAddress: "", placeId: "" })), { state: "empty" });
  });

  it("valid: an in-area pair, with optional geocoder metadata", () => {
    const fields = readLocationFields(form({ latitude: "30.0444", longitude: "31.2357", formattedAddress: "12 Tahrir St", placeId: "abc" }));
    assert.equal(fields.state, "valid");
    if (fields.state === "valid") {
      assert.equal(fields.location.latitude, 30.0444);
      assert.equal(fields.location.longitude, 31.2357);
      assert.equal(fields.location.placeId, "abc");
    }
  });

  it("invalid: supplied but not a usable in-area pair (garbage, NaN, one-sided, outside Egypt)", () => {
    for (const bad of [
      { latitude: "abc", longitude: "31.2" },
      { latitude: "NaN", longitude: "Infinity" },
      { latitude: "30.04", longitude: "" },
      { latitude: "", longitude: "31.2" },
      { latitude: "48.8566", longitude: "2.3522" },
      { latitude: "0x1e", longitude: "31.2" },
      { latitude: "91", longitude: "31" },
    ]) {
      assert.deepEqual(readLocationFields(form(bad)), { state: "invalid" }, JSON.stringify(bad));
    }
  });
});

describe("4D decideLocation: preserve a pin only for the text it was confirmed against", () => {
  const decide = (fields: Parameters<typeof decideLocation>[0]["fields"], nextText = TEXT, stored: StoredLocation = STORED) =>
    decideLocation({ stored, storedText: TEXT, nextText, fields });
  const newPin = { state: "valid", location: { latitude: 31.2001, longitude: 29.9187, formattedAddress: "Alexandria", placeId: "alex" } } as const;

  it("PRESERVES the pin when street and city are unchanged and the form has no map fields (profile)", () => {
    assert.deepEqual(decide({ state: "absent" }), STORED);
  });

  it("preserves it when only case or spacing changed (the same written address)", () => {
    assert.deepEqual(decide({ state: "absent" }, { address: "  12   TAHRIR st ", city: " cairo " }), STORED);
  });

  it("CLEARS the pin and ALL its metadata when the street changes without a newly confirmed location", () => {
    for (const state of ["absent", "empty", "invalid"] as const) {
      assert.deepEqual(decide({ state }, { address: "14 Tahrir St", city: "Cairo" }), NO_LOCATION, `street changed, ${state}`);
    }
  });

  it("CLEARS the pin when the city changes without a newly confirmed location", () => {
    for (const state of ["absent", "empty", "invalid"] as const) {
      assert.deepEqual(decide({ state }, { address: "12 Tahrir St", city: "Giza" }), NO_LOCATION, `city changed, ${state}`);
    }
  });

  it("stores a newly confirmed location, whether or not the text changed", () => {
    const expected = { latitude: 31.2001, longitude: 29.9187, formattedAddress: "Alexandria", placeId: "alex" };
    assert.deepEqual(decide(newPin), expected);
    assert.deepEqual(decide(newPin, { address: "5 Corniche", city: "Alexandria" }), expected);
  });

  it("an explicit removal (map fields sent empty) clears the pin when the text is unchanged", () => {
    assert.deepEqual(decide({ state: "empty" }), NO_LOCATION);
  });

  it("invalid map input is ignored and never erases a good pin (text unchanged)", () => {
    assert.deepEqual(decide({ state: "invalid" }), STORED);
  });

  it("returns ONLY the four map fields, even when handed a whole database row (it is spread into an update)", () => {
    const wholeRow = { ...STORED, id: "row-id", userId: "u", label: "OLD LABEL", fullName: "OLD NAME", phone: "OLD PHONE", address: "OLD STREET", isDefault: true };
    const expectedKeys = ["formattedAddress", "latitude", "longitude", "placeId"];
    for (const fields of [{ state: "absent" }, { state: "invalid" }, { state: "empty" }, newPin] as const) {
      for (const nextText of [TEXT, { address: "changed", city: "Cairo" }]) {
        const result = decideLocation({ stored: wholeRow, storedText: TEXT, nextText, fields });
        assert.deepEqual(Object.keys(result).sort(), expectedKeys, `${fields.state} / ${nextText.address}`);
      }
    }
  });

  it("never fabricates coordinates: an address with no pin stays without one", () => {
    for (const state of ["absent", "empty", "invalid"] as const) {
      assert.deepEqual(decide({ state }, TEXT, NO_LOCATION), NO_LOCATION);
    }
  });

  it("keeps metadata together with the pin (formatted address and place id are never left behind alone)", () => {
    for (const result of [decide({ state: "absent" }), decide(newPin), decide({ state: "empty" }), decide({ state: "absent" }, { address: "other", city: "Cairo" })]) {
      const hasPin = result.latitude !== null && result.longitude !== null;
      assert.equal(result.latitude === null, result.longitude === null, "latitude and longitude are a pair");
      if (!hasPin) assert.deepEqual([result.formattedAddress, result.placeId], [null, null]);
    }
  });
});

const ROW: AddressRow = {
  id: "11111111-1111-4111-8111-111111111111", label: "Home address", fullName: "Nora Ali", address: "12 Tahrir St", city: "Cairo",
  postalCode: "11511", country: "Egypt", phone: "+201001234567", latitude: 30.0444, longitude: 31.2357,
  formattedAddress: "12 Tahrir St, Giza, Egypt", placeId: "place-1", isDefault: true,
};

describe("4D address mapping", () => {
  it("the browser view has no user id and no dates, and carries the pin only as `location`", () => {
    const view = toAddressView(ROW);
    assert.deepEqual(Object.keys(view).sort(), ["address", "city", "country", "fullName", "id", "isDefault", "label", "location", "phone", "postalCode"]);
    assert.deepEqual(view.location, { latitude: 30.0444, longitude: 31.2357, formattedAddress: "12 Tahrir St, Giza, Egypt", placeId: "place-1" });
  });

  it("no pin means `location: null`, and the row's text fields never contain coordinates", () => {
    const view = toAddressView({ ...ROW, latitude: null, longitude: null, formattedAddress: null, placeId: null });
    assert.equal(view.location, null);
    for (const text of [view.address, view.city, view.fullName, view.country]) assert.doesNotMatch(text, /30\.04|31\.23/);
  });

  it("a missing label stays null: the UI shows a localized fallback, nothing language-specific is stored", () => {
    assert.equal(toAddressView({ ...ROW, label: null }).label, null);
  });

  it("maps to the checkout/profile address shape, omitting nulls instead of inventing empty strings", () => {
    const shipping = toShippingAddress({ ...ROW, label: null, phone: null, latitude: null, longitude: null, formattedAddress: null, placeId: null });
    assert.deepEqual(shipping, { fullName: "Nora Ali", address: "12 Tahrir St", city: "Cairo", postalCode: "11511", country: "Egypt" });
    assert.ok(shippingAddressSchema.safeParse(shipping).success);
    const full = toShippingAddress(ROW);
    assert.equal(full.phone, "+201001234567");
    assert.equal(full.latitude, 30.0444);
    assert.equal(full.placeId, "place-1");
    assert.ok(shippingAddressSchema.safeParse(full).success);
  });
});

describe("4D addressBookSchema", () => {
  const valid = { fullName: "Nora Ali", address: "12 Tahrir St", city: "Cairo", postalCode: "11511", country: "Egypt" };

  it("accepts a minimal address: label and phone are optional and blank means none", () => {
    for (const extra of [{}, { label: "", phone: "" }, { label: "   ", phone: "   " }, { label: null, phone: null }]) {
      const parsed = addressBookSchema.safeParse({ ...valid, ...extra });
      assert.ok(parsed.success, JSON.stringify(extra));
      assert.equal(parsed.data.label, undefined);
      assert.equal(parsed.data.phone, undefined);
    }
  });

  it("trims the label and accepts custom text up to 40 characters, rejecting more", () => {
    assert.equal(addressBookSchema.parse({ ...valid, label: "  Mum's flat  " }).label, "Mum's flat");
    assert.ok(addressBookSchema.safeParse({ ...valid, label: "x".repeat(40) }).success);
    const tooLong = addressBookSchema.safeParse({ ...valid, label: "x".repeat(41) });
    assert.equal(tooLong.success, false);
    if (!tooLong.success) assert.equal(tooLong.error.flatten().fieldErrors.label?.[0], "Label must be 40 characters or fewer");
  });

  it("normalizes localized phone digits to ASCII and still rejects invalid numbers (shared phone rule)", () => {
    assert.equal(addressBookSchema.parse({ ...valid, phone: "٠١٠٠١٢٣٤٥٦٧" }).phone, "01001234567");
    assert.equal(addressBookSchema.parse({ ...valid, phone: "+۲۰ ۱۰۰ ۱۲۳ ۴۵۶۷" }).phone, "+20 100 123 4567");
    for (const bad of ["abc12345", "12345", "1".repeat(21)]) {
      assert.equal(addressBookSchema.safeParse({ ...valid, phone: bad }).success, false, bad);
    }
  });

  it("keeps the existing required-field rules for name, street, city, postal code and country", () => {
    for (const [field, bad] of [["fullName", "A"], ["address", "abcd"], ["city", "C"], ["postalCode", "1"], ["country", "E"]] as const) {
      const parsed = addressBookSchema.safeParse({ ...valid, [field]: bad });
      assert.equal(parsed.success, false, field);
      if (!parsed.success) assert.deepEqual(Object.keys(parsed.error.flatten().fieldErrors), [field]);
    }
    assert.equal(addressBookSchema.safeParse({}).success, false);
  });

  it("ignores any client-supplied user id or other unknown field instead of carrying it through", () => {
    const parsed = addressBookSchema.parse({ ...valid, userId: "22222222-2222-4222-8222-222222222222", isDefault: true, id: "x" });
    for (const forbidden of ["userId", "isDefault", "id"]) assert.equal(forbidden in parsed, false, `${forbidden} must not survive parsing`);
    assert.deepEqual(Object.keys(parsed).filter((key) => !["label", "phone"].includes(key)).sort(), ["address", "city", "country", "fullName", "postalCode"]);
  });

  it("validates address ids as UUIDs and rejects anything else", () => {
    assert.ok(addressIdSchema.safeParse("11111111-1111-4111-8111-111111111111").success);
    for (const bad of ["", "1", "abc", "1; DROP TABLE \"Address\"", "../../etc/passwd", null, undefined, 42, "11111111-1111-4111-8111-11111111111g"]) {
      assert.equal(addressIdSchema.safeParse(bad).success, false, String(bad));
    }
  });

  it("the address limit and its translated message agree", () => {
    assert.equal(MAX_ADDRESSES_PER_USER, 10);
    for (const locale of ["en", "ar"] as const) assert.match(getTranslations(locale).srvAddressLimitReached, new RegExp(String(MAX_ADDRESSES_PER_USER)));
  });
});

describe("4D address form model", () => {
  it("starts from the address being edited, or from the account name for a new one", () => {
    const view = toAddressView(ROW);
    assert.deepEqual(initialAddressFormValues(view), {
      label: "Home address", fullName: "Nora Ali", address: "12 Tahrir St", city: "Cairo", postalCode: "11511", country: "Egypt", phone: "+201001234567",
    });
    const fresh = initialAddressFormValues(undefined, { fullName: "Account Name" });
    assert.equal(fresh.fullName, "Account Name");
    assert.equal(fresh.label, "");
    assert.equal(initialAddressFormValues(toAddressView({ ...ROW, label: null, phone: null })).label, "");
  });

  it("edits one field and leaves the rest untouched, and returns the same object for a no-op", () => {
    const start = initialAddressFormValues(toAddressView(ROW));
    const next = addressFormReducer(start, { type: "edit", field: "city", value: "Giza" });
    assert.equal(next.city, "Giza");
    assert.equal(next.address, start.address);
    assert.equal(addressFormReducer(next, { type: "edit", field: "city", value: "Giza" }), next);
  });

  it("has no action that accepts a server result: a failed save can never overwrite typed values", () => {
    assert.doesNotMatch(addressFormReducer.toString(), /fieldErrors|error|result|message/i);
  });

  it("focuses the first rejected field in form order", () => {
    assert.equal(firstInvalidAddressField({ phone: ["a"], city: ["b"] }), "city");
    assert.equal(firstInvalidAddressField({ label: ["a"], fullName: ["b"] }), "label");
    assert.equal(firstInvalidAddressField({}), undefined);
    assert.equal(firstInvalidAddressField(undefined), undefined);
  });
});
