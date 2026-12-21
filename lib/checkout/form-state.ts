/**
 * The checkout form's single state model (Phase 4C).
 *
 * Everything the customer can edit lives in ONE object, owned by the form
 * component through `useReducer(checkoutFormReducer, ...)`. Server action
 * results (validation errors, stock changes, coupon problems, order or payment
 * failures) are never fed back into it: they only decide which errors to show.
 * That is what guarantees a failed submission cannot clear, reset or overwrite
 * a single value. There is deliberately no reducer action that accepts a server
 * result.
 *
 * Pure and dependency-free, so the server action (to echo submitted values)
 * and the client form (to hold them) share exactly one definition.
 */

/**
 * The six fields that make up a saved address. Selecting a saved address replaces exactly these (Phase 4E);
 * `deliveryNotes` belongs to the order, never to an address, so it is not one of them.
 */
export const CHECKOUT_ADDRESS_FIELDS = ["fullName", "address", "city", "postalCode", "country", "phone"] as const;
export type CheckoutAddressField = (typeof CHECKOUT_ADDRESS_FIELDS)[number];

/** Every customer-editable text value. `deliveryNotes` (Phase 4E) is optional and last, so focus order matches the form. */
export const CHECKOUT_TEXT_FIELDS = [...CHECKOUT_ADDRESS_FIELDS, "deliveryNotes"] as const;
export type CheckoutTextField = (typeof CHECKOUT_TEXT_FIELDS)[number];

export type CheckoutPaymentMethod = "COD" | "PAYMOB";
export const CHECKOUT_PAYMENT_METHODS: readonly CheckoutPaymentMethod[] = ["COD", "PAYMOB"];
export const DEFAULT_PAYMENT_METHOD: CheckoutPaymentMethod = "COD";

export type CheckoutFormValues = Record<CheckoutTextField, string> & { paymentMethod: CheckoutPaymentMethod };

/** What the server echoes back after a failed attempt. Every field is optional. */
export type SubmittedCheckoutValues = Partial<CheckoutFormValues>;

function isPaymentMethod(value: unknown): value is CheckoutPaymentMethod {
  return typeof value === "string" && (CHECKOUT_PAYMENT_METHODS as readonly string[]).includes(value);
}

/**
 * Starting values: the saved address (if any), overlaid with whatever the
 * server echoed back (only non-empty on a server-rendered result, e.g. a
 * submission made before the page finished loading).
 */
export function initialCheckoutValues(
  address?: Partial<Record<CheckoutTextField, string | undefined>>,
  echoed?: SubmittedCheckoutValues,
): CheckoutFormValues {
  const values = { paymentMethod: DEFAULT_PAYMENT_METHOD } as CheckoutFormValues;
  for (const field of CHECKOUT_TEXT_FIELDS) values[field] = echoed?.[field] ?? address?.[field] ?? "";
  if (isPaymentMethod(echoed?.paymentMethod)) values.paymentMethod = echoed.paymentMethod;
  return values;
}

export type CheckoutFormAction =
  | { type: "edit"; field: CheckoutTextField; value: string }
  /**
   * Phase 4E: replace the six address fields in ONE step (selecting a saved address, or "use a new address").
   * Delivery notes and the payment method are the customer's own order-level choices and are left alone.
   * The values come from the customer's own choice among addresses the server sent, never from a server result.
   */
  | { type: "applyAddress"; values: Record<CheckoutAddressField, string> }
  | { type: "selectPayment"; method: CheckoutPaymentMethod };

export function checkoutFormReducer(state: CheckoutFormValues, action: CheckoutFormAction): CheckoutFormValues {
  switch (action.type) {
    case "edit":
      return state[action.field] === action.value ? state : { ...state, [action.field]: action.value };
    case "applyAddress": {
      if (CHECKOUT_ADDRESS_FIELDS.every((field) => state[field] === action.values[field])) return state;
      const next = { ...state };
      for (const field of CHECKOUT_ADDRESS_FIELDS) next[field] = action.values[field];
      return next;
    }
    case "selectPayment":
      return isPaymentMethod(action.method) && state.paymentMethod !== action.method
        ? { ...state, paymentMethod: action.method }
        : state;
  }
}

/**
 * The method the form actually submits. A customer's PAYMOB choice is kept for
 * as long as online payment is offered; it falls back to COD only when the
 * option itself no longer exists (it is never switched while it is available).
 */
export function resolvePaymentMethod(selected: CheckoutPaymentMethod, paymobEnabled: boolean): CheckoutPaymentMethod {
  return selected === "PAYMOB" && !paymobEnabled ? DEFAULT_PAYMENT_METHOD : selected;
}

/* -------------------------------------------------------------------------- */
/* Server echo                                                                */
/* -------------------------------------------------------------------------- */

/** Longer than the longest accepted value (delivery notes: 300), so even an over-long note comes back whole; it still bounds the echo. */
export const MAX_ECHOED_VALUE_LENGTH = 400;

/**
 * Copies the customer's own submitted values back into the failure state so a
 * client that lost its state (a submission before hydration) can restore them.
 * Only the six text fields and the payment method are echoed: never the
 * checkout key, coordinates, session data, or anything derived server-side.
 * The values are not logged and not modified (normalization happens only on
 * the successful path, after validation).
 */
export function echoSubmittedValues(formData: FormData): SubmittedCheckoutValues {
  const echoed: SubmittedCheckoutValues = {};
  for (const field of CHECKOUT_TEXT_FIELDS) {
    const value = formData.get(field);
    if (typeof value === "string") echoed[field] = value.slice(0, MAX_ECHOED_VALUE_LENGTH);
  }
  const method = formData.get("paymentMethod");
  if (isPaymentMethod(method)) echoed.paymentMethod = method;
  return echoed;
}

/* -------------------------------------------------------------------------- */
/* Showing field errors                                                       */
/* -------------------------------------------------------------------------- */

/** Which fields the customer has edited since a given server result arrived. */
export type FieldEdits = { against: unknown; fields: readonly string[] };

export function recordFieldEdit(edits: FieldEdits | undefined, against: unknown, field: string): FieldEdits {
  if (!edits || edits.against !== against) return { against, fields: [field] };
  return edits.fields.includes(field) ? edits : { against, fields: [...edits.fields, field] };
}

/**
 * A field's error describes the value that was SUBMITTED. Once the customer
 * edits that field it is stale, so it stops showing until the next attempt
 * (the value itself is, of course, kept).
 */
export function isFieldErrorVisible(edits: FieldEdits | undefined, against: unknown, field: string): boolean {
  return !(edits !== undefined && edits.against === against && edits.fields.includes(field));
}

/** First field (in form order) that has a server error, for moving focus to it. */
export function firstInvalidField(fieldErrors: Record<string, string[]> | undefined): CheckoutTextField | undefined {
  if (!fieldErrors) return undefined;
  return CHECKOUT_TEXT_FIELDS.find((field) => (fieldErrors[field]?.length ?? 0) > 0);
}
