// Phase 4E unit tests (no database, no framework): saved-address selection state, map-pin handling when
// switching addresses, address identity / duplicate rules, and delivery-notes validation. The server behavior
// that depends on PostgreSQL is covered in tests/integration/checkout-addresses-db.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { addressIdentityKey, findDuplicateAddress, sameAddressIdentity } from "../lib/addresses/content";
import type { AddressView } from "../lib/addresses/mapping";
import {
  CHECKOUT_ADDRESS_FIELDS,
  CHECKOUT_TEXT_FIELDS,
  checkoutFormReducer,
  echoSubmittedValues,
  firstInvalidField,
  initialCheckoutValues,
  type CheckoutFormValues,
} from "../lib/checkout/form-state";
import {
  addressViewToShipping,
  addressViewValues,
  canOfferSave,
  isEditedFromSaved,
  locationOfAddress,
  NEW_ADDRESS_VALUES,
  pickInitialAddress,
} from "../lib/checkout/saved-addresses";
import { isPinStale, normalizeAddressText } from "../lib/maps/pin-address";
import { getTranslations, localizeMessage, isRtl } from "../lib/i18n";
import {
  checkoutSchema,
  DELIVERY_NOTES_MAX_LENGTH,
  deliveryNotesSchema,
  shippingAddressSchema,
} from "../lib/validators";

const view = (over: Partial<AddressView> & { id: string }): AddressView => ({
  label: null,
  fullName: "Nora Ali",
  address: "12 Tahrir St",
  city: "Cairo",
  postalCode: "11511",
  country: "Egypt",
  phone: "+201001234567",
  isDefault: false,
  location: null,
  ...over,
});

const HOME = view({ id: "a-home", label: "Home", isDefault: true, location: { latitude: 30.0444, longitude: 31.2357, formattedAddress: "12 Tahrir St, Cairo", placeId: "home-place" } });
const WORK = view({ id: "b-work", label: "Work", fullName: "Omar Said", address: "77 Work Road", city: "Giza", postalCode: "12311", phone: null, location: { latitude: 30.0131, longitude: 31.2089 } });
const NOPIN = view({ id: "c-nopin", address: "5 Garden Street", city: "Alexandria", postalCode: "21500", phone: "+201112223334" });
const BOOK = [HOME, WORK, NOPIN];

const baseValues = (): CheckoutFormValues => initialCheckoutValues(addressViewToShipping(HOME));

describe("4E default preselection", () => {
  it("the default address is the one selected first, wherever it sits in the list", () => {
    assert.equal(pickInitialAddress([WORK, HOME, NOPIN])?.id, "a-home");
    assert.equal(pickInitialAddress(BOOK)?.id, "a-home");
  });

  it("falls back to the first listed when none is flagged, and to nothing when there are no addresses", () => {
    assert.equal(pickInitialAddress([{ ...WORK, isDefault: false }, NOPIN])?.id, "b-work");
    assert.equal(pickInitialAddress([]), undefined);
  });

  it("the form starts filled from the default address, including its phone and pin", () => {
    const values = initialCheckoutValues(addressViewToShipping(pickInitialAddress(BOOK)!));
    assert.equal(values.fullName, "Nora Ali");
    assert.equal(values.address, "12 Tahrir St");
    assert.equal(values.phone, "+201001234567");
    assert.equal(values.deliveryNotes, "");
    assert.deepEqual(locationOfAddress(HOME), { latitude: 30.0444, longitude: 31.2357, formattedAddress: "12 Tahrir St, Cairo", placeId: "home-place" });
  });
});

describe("4E selecting a saved address (the form model)", () => {
  it("replaces exactly the six address fields and leaves delivery notes and the payment method alone", () => {
    let state = checkoutFormReducer(baseValues(), { type: "edit", field: "deliveryNotes", value: "Floor 3, ring twice" });
    state = checkoutFormReducer(state, { type: "selectPayment", method: "PAYMOB" });
    state = checkoutFormReducer(state, { type: "applyAddress", values: addressViewValues(WORK) });
    assert.equal(state.fullName, "Omar Said");
    assert.equal(state.address, "77 Work Road");
    assert.equal(state.city, "Giza");
    assert.equal(state.postalCode, "12311");
    assert.equal(state.phone, "", "a saved address without a phone yields an empty phone field, never the previous address's phone");
    assert.equal(state.deliveryNotes, "Floor 3, ring twice");
    assert.equal(state.paymentMethod, "PAYMOB");
  });

  it("switching repeatedly always lands on exactly the selected record, with no residue from earlier ones", () => {
    const order = [WORK, NOPIN, HOME, WORK, HOME, NOPIN, NOPIN, HOME];
    let state = baseValues();
    for (const choice of order) {
      state = checkoutFormReducer(state, { type: "applyAddress", values: addressViewValues(choice) });
      for (const field of CHECKOUT_ADDRESS_FIELDS) assert.equal(state[field], addressViewValues(choice)[field], `${choice.id}.${field}`);
    }
  });

  it("edits made to one address are discarded when another is selected (selection always resets to the saved record)", () => {
    let state = checkoutFormReducer(baseValues(), { type: "edit", field: "address", value: "99 Edited Street" });
    state = checkoutFormReducer(state, { type: "applyAddress", values: addressViewValues(WORK) });
    state = checkoutFormReducer(state, { type: "applyAddress", values: addressViewValues(HOME) });
    assert.equal(state.address, "12 Tahrir St");
  });

  it("selecting what is already in the form returns the same state object (no needless re-render)", () => {
    const state = baseValues();
    assert.equal(checkoutFormReducer(state, { type: "applyAddress", values: addressViewValues(HOME) }), state);
  });

  it("'use a new address' empties the six fields but keeps notes and payment", () => {
    let state = checkoutFormReducer(baseValues(), { type: "edit", field: "deliveryNotes", value: "Back entrance" });
    state = checkoutFormReducer(state, { type: "applyAddress", values: NEW_ADDRESS_VALUES });
    for (const field of CHECKOUT_ADDRESS_FIELDS) assert.equal(state[field], "");
    assert.equal(state.deliveryNotes, "Back entrance");
  });
});

describe("4E map pin follows the address it was saved with", () => {
  it("each saved address exposes its own pin, and an address without one exposes none (never the previous address's)", () => {
    assert.equal(locationOfAddress(HOME)?.placeId, "home-place");
    assert.deepEqual(locationOfAddress(WORK), { latitude: 30.0131, longitude: 31.2089 });
    assert.equal(locationOfAddress(NOPIN), undefined);
    // Walking A -> B -> C: the pin of the selected address is always the selected address's own.
    for (const choice of [HOME, NOPIN, WORK, NOPIN, HOME]) assert.deepEqual(locationOfAddress(choice) ?? null, choice.location);
  });

  it("a pin confirmed for address A is stale against address B's text, so it could never be submitted for B", () => {
    const snapshotOfA = normalizeAddressText({ address: HOME.address, city: HOME.city });
    assert.equal(isPinStale(snapshotOfA, { address: WORK.address, city: WORK.city }), true);
    assert.equal(isPinStale(snapshotOfA, { address: HOME.address, city: HOME.city }), false);
  });

  it("after selecting B, editing its street or city invalidates B's pin (4B rule intact), while harmless edits do not", () => {
    const snapshot = normalizeAddressText({ address: WORK.address, city: WORK.city });
    assert.equal(isPinStale(snapshot, { address: "78 Work Road", city: WORK.city }), true);
    assert.equal(isPinStale(snapshot, { address: WORK.address, city: "Alexandria" }), true);
    assert.equal(isPinStale(snapshot, { address: "  77  WORK road ", city: " giza" }), false);
  });

  it("the pre-fill shape carries the saved pin and parses with the shared schema", () => {
    const shipping = addressViewToShipping(HOME);
    assert.equal(shipping.latitude, 30.0444);
    assert.equal(shipping.placeId, "home-place");
    assert.equal(shippingAddressSchema.safeParse(shipping).success, true);
    assert.equal("latitude" in addressViewToShipping(NOPIN), false);
    assert.equal("phone" in addressViewToShipping(WORK), false);
  });
});

describe("4E identity, edits and duplicates", () => {
  it("'edited' notices any change to the six fields and ignores surrounding whitespace", () => {
    const values = addressViewValues(HOME);
    assert.equal(isEditedFromSaved(values, HOME), false);
    assert.equal(isEditedFromSaved({ ...values, address: " 12 Tahrir St  " }, HOME), false);
    assert.equal(isEditedFromSaved({ ...values, address: "12 Tahrir St, floor 3" }, HOME), true);
    assert.equal(isEditedFromSaved({ ...values, phone: "" }, HOME), true);
  });

  it("the same place and name is the same address regardless of case, spacing, Unicode form, phone and pin", () => {
    const variant: AddressView = { ...HOME, address: "  12  TAHRIR st ", city: "cairo", phone: null, location: null };
    assert.equal(sameAddressIdentity(HOME, variant), true);
    assert.equal(sameAddressIdentity(HOME, { ...HOME, fullName: "Someone Else" }), false);
    assert.equal(sameAddressIdentity(HOME, { ...HOME, postalCode: "11512" }), false);
    // No separator collisions: shifting text between fields never makes two different addresses equal.
    assert.notEqual(
      addressIdentityKey({ fullName: "A", address: "b|c", city: "d", postalCode: "11111", country: "Egypt" }),
      addressIdentityKey({ fullName: "A", address: "b", city: "c|d", postalCode: "11111", country: "Egypt" }),
    );
  });

  it("finds the duplicate among saved addresses, and offers 'save' only when it would add something", () => {
    assert.equal(findDuplicateAddress({ ...addressViewValues(WORK), address: "77 work road" }, BOOK)?.id, "b-work");
    assert.equal(findDuplicateAddress({ ...addressViewValues(HOME), address: "somewhere new 1" }, BOOK), undefined);
    assert.equal(canOfferSave(addressViewValues(HOME), BOOK), false, "an unmodified saved address has nothing to save");
    assert.equal(canOfferSave({ ...addressViewValues(HOME), address: "12 Tahrir St, floor 3" }, BOOK), true);
    assert.equal(canOfferSave(NEW_ADDRESS_VALUES, BOOK), true);
    assert.equal(canOfferSave(addressViewValues(HOME), []), true, "a customer with no saved addresses can save their first");
  });
});

describe("4E delivery notes validation", () => {
  const parse = (value: unknown) => deliveryNotesSchema.safeParse(value);

  it("blank, whitespace and missing values mean 'no notes' (absent, never an empty string)", () => {
    for (const value of [undefined, null, "", "   ", "\n \r\n "]) {
      const result = parse(value);
      assert.equal(result.success, true);
      assert.equal(result.success && result.data, undefined);
    }
  });

  it("trims and normalizes line breaks before storing", () => {
    const result = parse("  Floor 3\r\nApartment 5\rRing twice  ");
    assert.equal(result.success && result.data, "Floor 3\nApartment 5\nRing twice");
  });

  it("accepts exactly 300 characters and rejects 301, counting what is stored", () => {
    assert.equal(DELIVERY_NOTES_MAX_LENGTH, 300);
    assert.equal(parse("x".repeat(300)).success, true);
    const long = parse("x".repeat(301));
    assert.equal(long.success, false);
    assert.equal(!long.success && long.error.issues[0].message, "Delivery notes must be 300 characters or fewer");
    // Padding that trimming removes does not count against the limit.
    assert.equal(parse(`  ${"x".repeat(300)}  `).success, true);
  });

  it("accepts Arabic, English and mixed text with digits and punctuation", () => {
    for (const text of ["الدور الثالث، شقة ٥، المدخل الخلفي", "Floor 3 - apt 5 (ring twice)", "الدور 3 / Apt 5 — اتصل قبل الوصول 📞"]) {
      const result = parse(text);
      assert.equal(result.success && result.data, text);
    }
  });

  it("rejects control characters and bidirectional override characters, but allows ZWNJ", () => {
    for (const text of ["bad\u0000note", "bad\u0007note", "bad\u007Fnote", "evil\u202Etext", "evil\u2066text"]) {
      const result = parse(text);
      assert.equal(result.success, false, JSON.stringify(text));
      assert.equal(!result.success && result.error.issues[0].message, "Delivery notes contain unsupported characters");
    }
    assert.equal(parse("می\u200Cخواهم").success, true);
  });

  it("rejects non-string input rather than coercing it", () => {
    assert.equal(parse(42).success, false);
    assert.equal(parse({ note: "x" }).success, false);
  });

  it("is part of the checkout and snapshot schemas, optional, and survives parsing into the snapshot", () => {
    const base = { fullName: "Nora Ali", address: "12 Tahrir St", city: "Cairo", postalCode: "11511", country: "Egypt", phone: "01001234567", paymentMethod: "COD", shippingMethod: "STANDARD", checkoutKey: "11111111-1111-4111-8111-111111111111" };
    const withNotes = checkoutSchema.safeParse({ ...base, deliveryNotes: " Floor 3 " });
    assert.equal(withNotes.success && withNotes.data.deliveryNotes, "Floor 3");
    const snapshot = withNotes.success ? shippingAddressSchema.parse(withNotes.data) : undefined;
    assert.equal(snapshot?.deliveryNotes, "Floor 3");
    const without = checkoutSchema.safeParse(base);
    assert.equal(without.success && "deliveryNotes" in without.data && without.data.deliveryNotes !== undefined, false);
    const tooLong = checkoutSchema.safeParse({ ...base, deliveryNotes: "x".repeat(301) });
    assert.equal(tooLong.success, false);
    assert.deepEqual(!tooLong.success && Object.keys(tooLong.error.flatten().fieldErrors), ["deliveryNotes"]);
  });

  it("historical order snapshots (no notes field at all) still parse, with notes simply absent", () => {
    const historical = { fullName: "Old Customer", address: "1 Old Street", city: "Cairo", postalCode: "11511", country: "Egypt", phone: "01001234567" };
    const parsed = shippingAddressSchema.safeParse(historical);
    assert.equal(parsed.success, true);
    assert.equal(parsed.success && parsed.data.deliveryNotes, undefined);
    assert.equal(shippingAddressSchema.safeParse({ ...historical, latitude: 30.1, longitude: 31.2, formattedAddress: "x" }).success, true);
  });
});

describe("4E checkout form state keeps notes through failures", () => {
  it("delivery notes are an echoed text field and sit last in the focus order", () => {
    assert.equal(CHECKOUT_TEXT_FIELDS[CHECKOUT_TEXT_FIELDS.length - 1], "deliveryNotes");
    const data = new FormData();
    data.set("deliveryNotes", "الدور الثالث\nشقة 5");
    assert.equal(echoSubmittedValues(data).deliveryNotes, "الدور الثالث\nشقة 5");
    assert.equal(firstInvalidField({ deliveryNotes: ["too long"] }), "deliveryNotes");
    assert.equal(firstInvalidField({ deliveryNotes: ["too long"], phone: ["bad"] }), "phone", "an invalid address field is focused before the notes");
  });

  it("an echoed over-long note round-trips whole, so the customer can shorten it", () => {
    const data = new FormData();
    data.set("deliveryNotes", "y".repeat(301));
    assert.equal(echoSubmittedValues(data).deliveryNotes?.length, 301);
  });

  it("the pre-hydration echo restores notes over the pre-fill", () => {
    const values = initialCheckoutValues(addressViewToShipping(HOME), { deliveryNotes: "Typed before hydration" });
    assert.equal(values.deliveryNotes, "Typed before hydration");
    assert.equal(values.address, "12 Tahrir St");
  });
});

describe("4E Arabic / English text and RTL", () => {
  const keys = [
    "savedAddressesHeading", "savedAddressesHelp", "savedAddressesListLabel", "useNewAddress", "useNewAddressHelp", "editedForThisOrder",
    "saveAddressToBook", "saveAddressToBookHelp", "deliveryNotesLabel", "deliveryNotesHelp", "deliveryNotesHeading",
    "addressSaveSaved", "addressSaveExists", "addressSaveLimit", "addressSaveFailed", "addressSaveDiffers",
  ] as const;

  it("every new interface string exists in both languages, is non-empty, and the Arabic is really Arabic", () => {
    const en = getTranslations("en");
    const ar = getTranslations("ar");
    for (const key of keys) {
      assert.ok(en[key].length > 0, `en.${key}`);
      assert.match(ar[key], /[\u0600-\u06FF]/, `ar.${key} contains Arabic`);
      assert.notEqual(ar[key], en[key], `ar.${key} is translated`);
    }
  });

  it("the server validation messages for notes localize to Arabic (registered in the dictionary)", () => {
    assert.match(localizeMessage("ar", "Delivery notes must be 300 characters or fewer"), /300/);
    assert.match(localizeMessage("ar", "Delivery notes must be 300 characters or fewer"), /[\u0600-\u06FF]/);
    assert.match(localizeMessage("ar", "Delivery notes contain unsupported characters"), /[\u0600-\u06FF]/);
    assert.equal(localizeMessage("en", "Delivery notes contain unsupported characters"), "Delivery notes contain unsupported characters");
  });

  it("Arabic is right-to-left, English left-to-right (the layout direction the new fields inherit)", () => {
    assert.equal(isRtl("ar"), true);
    assert.equal(isRtl("en"), false);
  });
});
