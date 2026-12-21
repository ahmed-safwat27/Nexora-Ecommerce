import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  checkoutFormReducer,
  CHECKOUT_TEXT_FIELDS,
  echoSubmittedValues,
  firstInvalidField,
  initialCheckoutValues,
  isFieldErrorVisible,
  MAX_ECHOED_VALUE_LENGTH,
  recordFieldEdit,
  resolvePaymentMethod,
  type CheckoutFormAction,
  type CheckoutFormValues,
  type CheckoutTextField,
} from "../lib/checkout/form-state";
import { checkoutSchema } from "../lib/validators";

const VALID: CheckoutFormValues = {
  fullName: "Nora Ali",
  address: "12 Tahrir St, Apt 5, floor 3",
  city: "Cairo",
  postalCode: "11511",
  country: "Egypt",
  phone: "01001234567",
  deliveryNotes: "",
  paymentMethod: "PAYMOB",
};
const KEY = "11111111-1111-4111-8111-111111111111";

/** Exactly what the browser submits for the form (and what `placeOrderAction` parses). */
function submission(values: CheckoutFormValues, extra: Record<string, string> = {}): FormData {
  const data = new FormData();
  for (const field of CHECKOUT_TEXT_FIELDS) data.set(field, values[field]);
  data.set("paymentMethod", values.paymentMethod);
  data.set("shippingMethod", "STANDARD");
  data.set("checkoutKey", KEY);
  for (const [key, value] of Object.entries(extra)) data.set(key, value);
  return data;
}

function validate(data: FormData) {
  return checkoutSchema.safeParse({
    fullName: data.get("fullName"), address: data.get("address"), city: data.get("city"),
    postalCode: data.get("postalCode"), country: data.get("country"), phone: data.get("phone"), deliveryNotes: data.get("deliveryNotes"),
    paymentMethod: data.get("paymentMethod"), shippingMethod: data.get("shippingMethod"), checkoutKey: data.get("checkoutKey"),
  });
}

describe("4C form model: initial values", () => {
  it("starts from the saved address and defaults payment to COD", () => {
    const values = initialCheckoutValues({ fullName: "A B", address: "1 St", city: "C", postalCode: "1", country: "E", phone: "0100" });
    assert.deepEqual(values, { fullName: "A B", address: "1 St", city: "C", postalCode: "1", country: "E", phone: "0100", deliveryNotes: "", paymentMethod: "COD" });
  });

  it("starts empty with no saved address (guests of the form, new customers)", () => {
    const values = initialCheckoutValues();
    for (const field of CHECKOUT_TEXT_FIELDS) assert.equal(values[field], "");
    assert.equal(values.paymentMethod, "COD");
  });

  it("a server echo overrides the saved address (a result rendered before hydration), including payment", () => {
    const values = initialCheckoutValues({ fullName: "Saved", city: "Saved City" }, { fullName: "Typed", paymentMethod: "PAYMOB" });
    assert.equal(values.fullName, "Typed");
    assert.equal(values.city, "Saved City", "fields not echoed fall back to the saved address");
    assert.equal(values.paymentMethod, "PAYMOB");
  });

  it("ignores an echoed payment method that is not one of the real options", () => {
    const values = initialCheckoutValues(undefined, { paymentMethod: "BITCOIN" as never });
    assert.equal(values.paymentMethod, "COD");
  });
});

describe("4C form model: reducer", () => {
  it("edits exactly one field and leaves every other value and the payment method alone", () => {
    for (const field of CHECKOUT_TEXT_FIELDS) {
      const next = checkoutFormReducer(VALID, { type: "edit", field, value: "changed" });
      for (const other of CHECKOUT_TEXT_FIELDS) assert.equal(next[other], other === field ? "changed" : VALID[other], `${field} → ${other}`);
      assert.equal(next.paymentMethod, "PAYMOB");
    }
  });

  it("an unchanged edit returns the same object (no needless re-render)", () => {
    assert.equal(checkoutFormReducer(VALID, { type: "edit", field: "city", value: "Cairo" }), VALID);
    assert.equal(checkoutFormReducer(VALID, { type: "selectPayment", method: "PAYMOB" }), VALID);
  });

  it("selecting a payment method changes only the payment method", () => {
    const next = checkoutFormReducer(VALID, { type: "selectPayment", method: "COD" });
    assert.equal(next.paymentMethod, "COD");
    for (const field of CHECKOUT_TEXT_FIELDS) assert.equal(next[field], VALID[field]);
  });

  it("rejects an unknown payment method rather than storing it", () => {
    assert.equal(checkoutFormReducer(VALID, { type: "selectPayment", method: "CASH" as never }), VALID);
  });

  it("keeps values exactly as typed: whitespace, Arabic digits and RTL text are not rewritten", () => {
    let state = VALID;
    for (const [field, value] of [["phone", "٠١٠٠ ١٢٣"], ["address", "  شارع التحرير ١٢  "], ["fullName", "نورا  علي"]] as const) {
      state = checkoutFormReducer(state, { type: "edit", field, value });
      assert.equal(state[field], value);
    }
  });

  it("has NO action that accepts a server result: a failed submission can never overwrite customer input", () => {
    const actions: CheckoutFormAction["type"][] = ["edit", "selectPayment"];
    const source = checkoutFormReducer.toString();
    for (const type of actions) assert.ok(source.includes(`"${type}"`));
    assert.doesNotMatch(source, /fieldErrors|error|state\.values|echo|result/i);
  });
});

describe("4C payment method state", () => {
  it("keeps PAYMOB selected for as long as online payment is offered", () => {
    assert.equal(resolvePaymentMethod("PAYMOB", true), "PAYMOB");
  });

  it("keeps COD as COD in every case", () => {
    assert.equal(resolvePaymentMethod("COD", true), "COD");
    assert.equal(resolvePaymentMethod("COD", false), "COD");
  });

  it("falls back to COD only when the PAYMOB option does not exist at all (existing visibility rules)", () => {
    assert.equal(resolvePaymentMethod("PAYMOB", false), "COD");
  });
});

describe("4C server echo: nothing the customer typed is lost on a failure", () => {
  it("round-trips every value and the payment method exactly, for each invalid field in turn", () => {
    const invalid: Record<CheckoutTextField, string> = { fullName: "A", address: "abcd", city: "C", postalCode: "1", country: "E", phone: "abc12345", deliveryNotes: "x".repeat(301) };
    for (const field of CHECKOUT_TEXT_FIELDS) {
      const values = { ...VALID, [field]: invalid[field] };
      const data = submission(values);
      const parsed = validate(data);

      assert.equal(parsed.success, false, `${field} should be rejected`);
      if (parsed.success) continue;
      const errors = parsed.error.flatten().fieldErrors as Record<string, string[]>;
      assert.deepEqual(Object.keys(errors), [field], `only ${field} is reported`);
      assert.deepEqual(echoSubmittedValues(data), values, `${field}: every submitted value is echoed unchanged`);
    }
  });

  it("round-trips when several fields are invalid at once, with every field error reported", () => {
    const values: CheckoutFormValues = { ...VALID, fullName: "", address: "x", phone: "٠١٢" };
    const data = submission(values);
    const parsed = validate(data);
    assert.equal(parsed.success, false);
    if (!parsed.success) {
      const errors = parsed.error.flatten().fieldErrors as Record<string, string[]>;
      for (const field of ["fullName", "address", "phone"]) assert.ok(errors[field]?.length, field);
      assert.equal(firstInvalidField(errors), "fullName", "focus goes to the first invalid field in form order");
    }
    assert.deepEqual(echoSubmittedValues(data), values);
  });

  it("echoes the ORIGINAL typed text, not the normalized phone: normalization only happens after validation succeeds", () => {
    const values = { ...VALID, phone: "٠١٠٠١٢٣٤٥٦٧", postalCode: "x" };
    const data = submission(values);
    assert.equal(echoSubmittedValues(data).phone, "٠١٠٠١٢٣٤٥٦٧");
  });

  it("echoes the same values for non-field failures (stock changed, coupon invalid, order or payment failure)", () => {
    const data = submission(VALID);
    assert.equal(validate(data).success, true, "the values are valid; the failure is server-side");
    assert.deepEqual(echoSubmittedValues(data), VALID);
  });

  it("never echoes anything but the six text fields and the payment method", () => {
    const data = submission(VALID, { latitude: "30.04", longitude: "31.23", formattedAddress: "x", placeId: "p", session: "secret-session", token: "t", password: "hunter2" });
    const echoed = echoSubmittedValues(data);
    assert.deepEqual(Object.keys(echoed).sort(), [...CHECKOUT_TEXT_FIELDS, "paymentMethod"].sort());
    const text = JSON.stringify(echoed);
    for (const secret of [KEY, "secret-session", "hunter2", "30.04", "STANDARD"]) assert.ok(!text.includes(secret), secret);
  });

  it("ignores missing fields, non-string entries and unknown payment methods", () => {
    const data = new FormData();
    data.set("fullName", "Nora");
    data.set("phone", new File(["x"], "x.txt"));
    data.set("paymentMethod", "CASH");
    assert.deepEqual(echoSubmittedValues(data), { fullName: "Nora" });
    assert.deepEqual(echoSubmittedValues(new FormData()), {});
  });

  it("bounds the echo so an oversized payload cannot be reflected back", () => {
    const data = submission({ ...VALID, address: "a".repeat(5000) });
    assert.equal(echoSubmittedValues(data).address?.length, MAX_ECHOED_VALUE_LENGTH);
  });
});

describe("4C field error display", () => {
  const result = { error: "x" }; // identity of a server result
  const nextResult = { error: "x" };

  it("shows every error from a fresh result", () => {
    for (const field of CHECKOUT_TEXT_FIELDS) assert.equal(isFieldErrorVisible(undefined, result, field), true);
  });

  it("hides only the edited field's error, because it describes the value that was submitted", () => {
    const edits = recordFieldEdit(undefined, result, "phone");
    assert.equal(isFieldErrorVisible(edits, result, "phone"), false);
    assert.equal(isFieldErrorVisible(edits, result, "city"), true);
  });

  it("accumulates edits within one result, and a NEW result shows its errors again", () => {
    let edits = recordFieldEdit(undefined, result, "phone");
    edits = recordFieldEdit(edits, result, "city");
    assert.equal(isFieldErrorVisible(edits, result, "phone"), false);
    assert.equal(isFieldErrorVisible(edits, result, "city"), false);
    assert.equal(isFieldErrorVisible(edits, nextResult, "phone"), true, "a failed retry re-reports the field");
    const restarted = recordFieldEdit(edits, nextResult, "country");
    assert.deepEqual(restarted.fields, ["country"]);
  });

  it("repeated edits of the same field do not grow the list", () => {
    const once = recordFieldEdit(undefined, result, "phone");
    assert.equal(recordFieldEdit(once, result, "phone"), once);
  });

  it("focus goes to the first invalid field in FORM order, regardless of error order", () => {
    assert.equal(firstInvalidField({ phone: ["a"], city: ["b"] }), "city");
    assert.equal(firstInvalidField({ fullName: ["a"], phone: ["b"] }), "fullName");
    assert.equal(firstInvalidField({}), undefined);
    assert.equal(firstInvalidField(undefined), undefined);
    assert.equal(firstInvalidField({ unknownField: ["x"], city: [] }), undefined);
  });
});
