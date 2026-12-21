import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { getTranslations } from "../lib/i18n";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const form = read("components/checkout/checkout-form.tsx");
const action = read("lib/actions/order.actions.ts");
const picker = read("components/checkout/location-picker.tsx");
const validators = read("lib/validators.ts");
const formState = read("lib/checkout/form-state.ts");

/** Source without comments, so rules about CODE are not tripped by words in explanations. */
const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
/** The body of every `useEffect(() => { ... }, [deps])` block, examined one by one. */
const effectBlocks = (source: string) => code(source).match(/useEffect\(\(\) => \{[\s\S]*?\n  \}, \[[^\]]*\]\);/g) ?? [];

describe("4C form: one controlled state model, no automatic reset", () => {
  it("has no uncontrolled inputs left: no defaultValue / defaultChecked anywhere in the form", () => {
    assert.doesNotMatch(form, /defaultValue|defaultChecked/);
  });

  it("every customer-editable value comes from the single reducer model", () => {
    assert.match(form, /useReducer\(checkoutFormReducer, null, \(\) => initialCheckoutValues\(address, state\.values\)\)/);
    assert.match(form, /value=\{values\[name\]\}/);
    assert.match(form, /checked=\{paymentMethod === "COD"\}/);
    assert.match(form, /checked=\{paymentMethod === "PAYMOB"\}/);
    const inputs = form.match(/<(?:Input|input)\b[\s\S]*?\/>/g) ?? [];
    for (const input of inputs) {
      if (/type="hidden"/.test(input)) continue;
      assert.match(input, /value=|checked=/, `input not driven by state: ${input.slice(0, 80)}`);
    }
  });

  it("server results never write into the model: no effect or handler copies state.values / fieldErrors back", () => {
    // Phase 4E added exactly one more action, `applyAddress`, and it may only be dispatched by the customer's own
    // address choice (`chooseAddress`), never from an effect or a server result.
    assert.doesNotMatch(code(form), /dispatch\(\{ type: "(?!edit|selectPayment|applyAddress)/);
    assert.equal((code(form).match(/dispatch\(\{ type: "applyAddress"/g) ?? []).length, 1);
    assert.match(code(form), /function chooseAddress\([^)]*\) \{[\s\S]*?dispatch\(\{ type: "applyAddress"/);
    const effects = effectBlocks(form);
    assert.ok(effects.length >= 2, "the form's effects were found");
    for (const effect of effects) assert.doesNotMatch(effect, /dispatch|setEdits|state\.values/, "no effect writes server results into form state");
    // state.values is only read once, to seed the reducer.
    assert.equal((code(form).match(/state\.values/g) ?? []).length, 1);
  });

  it("takes over submit so React never auto-resets the form: preventDefault + startTransition, with `action` kept as the pre-hydration fallback", () => {
    assert.match(form, /<form ref=\{formRef\} action=\{formAction\} onSubmit=\{handleSubmit\}/);
    const handler = form.slice(form.indexOf("function handleSubmit"), form.indexOf("useEffect(() => {\n    if (!pending)"));
    assert.match(handler, /event\.preventDefault\(\);/);
    assert.match(handler, /new FormData\(event\.currentTarget\)/);
    assert.match(handler, /startTransition\(\(\) => formAction\(data\)\)/);
    assert.ok(handler.indexOf("event.preventDefault()") < handler.indexOf("startTransition"));
  });

  it("never resets or re-keys the form", () => {
    assert.doesNotMatch(form, /\.reset\(|requestFormReset|<form[^>]*\bkey=/);
    assert.doesNotMatch(form, /eslint-disable/);
  });

  it("guards against duplicate submission twice: pending state AND a synchronous in-flight flag released when pending settles", () => {
    assert.match(form, /if \(pending \|\| submittingRef\.current\) return;/);
    assert.match(form, /submittingRef\.current = true;/);
    assert.match(form, /if \(!pending\) submittingRef\.current = false;/);
    assert.match(form, /disabled=\{pending\}/);
  });

  it("holds the idempotency key in state, so a failed retry reuses it even if the parent passes a new one", () => {
    assert.match(form, /const \[stableCheckoutKey\] = useState\(checkoutKey\);/);
    assert.match(form, /name="checkoutKey" value=\{stableCheckoutKey\}/);
    assert.doesNotMatch(form, /name="checkoutKey" value=\{checkoutKey\}/);
    assert.doesNotMatch(form, /randomUUID|crypto\./);
  });

  it("keeps the payment rules: COD always offered, PAYMOB only when enabled, selection never silently switched", () => {
    assert.match(form, /\{paymobEnabled \? \(/);
    assert.match(form, /resolvePaymentMethod\(values\.paymentMethod, paymobEnabled\)/);
    assert.match(formState, /return selected === "PAYMOB" && !paymobEnabled \? DEFAULT_PAYMENT_METHOD : selected;/);
    assert.match(form, /name="paymentMethod"\s+value="COD"/);
    assert.match(form, /name="paymentMethod"\s+value="PAYMOB"/);
  });

  it("shows server field errors per field and moves focus to the first invalid one", () => {
    assert.match(form, /state\.fieldErrors\?\.\[name\]\?\.\[0\]/);
    assert.match(form, /isFieldErrorVisible\(edits, state, name\)/);
    assert.match(form, /firstInvalidField\(state\.fieldErrors\)/);
    assert.match(form, /formRef\.current\?\.elements\.namedItem\(first\)/);
    assert.match(form, /aria-invalid=\{Boolean\(error\)\}/);
    assert.match(form, /role="alert"/);
  });

  it("the cart summary, shipping text and totals are untouched by this phase", () => {
    for (const marker of ["t.orderSummary", "cart.subtotal", "cart.shippingPrice", "cart.taxPrice", "cart.totalPrice", "t.shippingServerCalculated", "t.pricesStockVerifiedBeforeOrder"]) {
      assert.ok(form.includes(marker), marker);
    }
  });
});

describe("4C server action: structured failures, nothing leaked, business logic untouched", () => {
  it("every failure goes through one helper that echoes the submitted values; no bare error returns remain", () => {
    assert.match(action, /function checkoutFailure\(formData: FormData, error: string, fieldErrors\?: Record<string, string\[\]>\): CheckoutActionState/);
    assert.equal((action.match(/return checkoutFailure\(/g) ?? []).length, 5, "the four 4C failures plus the 4E saved-address ownership failure");
    assert.doesNotMatch(action, /return \{ error:/);
  });

  it("keeps field errors structured, and keeps the existing business messages", () => {
    assert.match(action, /checkoutFailure\(formData, "Please correct the highlighted checkout details\.", parsed\.error\.flatten\(\)\.fieldErrors\)/);
    assert.match(action, /if \(error instanceof CommerceError\) return checkoutFailure\(formData, error\.message\);/);
    assert.match(action, /checkoutFailure\(formData, "Unable to create your order right now\. Please try again\."\)/);
    assert.match(action, /checkoutFailure\(formData, "Please sign in before placing your order\."\)/);
  });

  it("never returns raw error objects, stacks or database details: only curated strings", () => {
    assert.doesNotMatch(action, /error\.stack|\.stack\b|JSON\.stringify\(error|String\(error\)|error: error[,}]/);
    const catchBlock = action.slice(action.indexOf("if (error instanceof CommerceError) return checkoutFailure"), action.indexOf("export async function placeOrderAction") === -1 ? undefined : undefined);
    assert.doesNotMatch(catchBlock.split("\n").slice(0, 3).join("\n"), /error\.message\)?\s*\+/);
  });

  it("does not log customer form contents", () => {
    assert.doesNotMatch(action, /console\.(log|info|warn|error)\([^)]*(formData|fullName|phone|address|values)/);
    const reports = action.match(/reportServerError\([^)]*\)/g) ?? [];
    for (const report of reports) assert.doesNotMatch(report, /formData|values|phone|address/);
  });

  it("the echoed values exclude the checkout key and everything server-side", () => {
    assert.doesNotMatch(code(formState), /checkoutKey|latitude|longitude|userId|session/);
  });

  it("preserves idempotency, ownership and the transaction untouched: the key still flows from the form into createOrder", () => {
    assert.match(action, /userId_checkoutKey: \{ userId, checkoutKey \}/);
    assert.match(action, /isolationLevel: "Serializable"/);
    assert.match(action, /buildTrustedCheckoutSummary\(userId, \{ client: tx, rejectChanges: true \}\)/);
    assert.match(action, /const session = await auth\(\);/);
    assert.match(action, /if \(!session\?\.user\?\.id\) return checkoutFailure/);
  });

  it("keeps Zod authoritative: the schema is still the gate and nothing weaker was added on the client", () => {
    assert.match(action, /checkoutSchema\.safeParse\(checkoutFromFormData\(formData\)\)/);
    assert.doesNotMatch(form, /safeParse|checkoutSchema|z\.|zod/);
  });
});

describe("4C validation rules: only the phone representation changed", () => {
  it("phone is defined once and shared by checkout, the address/profile schema and the address book (Phase 4D)", () => {
    assert.equal((validators.match(/const phoneNumberSchema =/g) ?? []).length, 1, "exactly one definition");
    assert.equal((validators.match(/phoneNumberSchema/g) ?? []).length, 4, "one definition + three consumers");
    assert.match(validators, /phone: phoneNumberSchema\.optional\(\),/);
    assert.match(validators, /phone: phoneNumberSchema,/);
    assert.match(validators, /phone: z\.preprocess\(blankToUndefined, phoneNumberSchema\.optional\(\)\),/);
    assert.doesNotMatch(validators, /\.regex\(\/\^\\\+\?\[0-9 \(\)-\]\+\$\//, "no second copy of the pattern");
  });

  it("postal code and country rules are unchanged (still required, same lengths, same storage)", () => {
    assert.match(validators, /postalCode: z\.string\(\)\.trim\(\)\.min\(2, "Postal code is required"\)\.max\(20\)/);
    assert.match(validators, /country: z\.string\(\)\.trim\(\)\.min\(2, "Country is required"\)\.max\(100\)/);
  });
});

describe("4C map integration stays separate and consistent", () => {
  it("the picker reads street and city from the single model and writes only through the explicit apply callback", () => {
    assert.match(form, /const addressText = \{ address: values\.address, city: values\.city \};/);
    assert.match(form, /onApplyAddress=\{\(text\) => editField\("address", text\)\}/);
    assert.equal((picker.match(/onApplyAddress\(/g) ?? []).length, 2);
  });

  it("the picker reports text changes to the session (never to start a lookup) from an effect keyed on the two strings only", () => {
    assert.match(picker, /session\.setAddressText\(\{ address: streetText, city: cityText \}\);\s*\}, \[session, streetText, cityText\]\);/);
    const effects = effectBlocks(picker);
    assert.ok(effects.length >= 2, "the picker's block effects were found");
    for (const effect of effects) {
      assert.doesNotMatch(effect, /findAddress|\.geocode\(/, "no effect ever starts a lookup");
      // The map effect only REGISTERS movePin as the callback for the customer's own drag/click.
      if (/movePin/.test(effect)) assert.match(effect, /onUserPin: \(position, source\) => session\.movePin\(position, source\)/);
    }
  });

  it("a stale lookup shows a localized message in both languages", () => {
    assert.match(picker, /case "stale": return t\.mapFindStale;/);
    assert.notEqual(getTranslations("en").mapFindStale, getTranslations("ar").mapFindStale);
    assert.match(getTranslations("ar").mapFindStale, /[\u0600-\u06FF]/);
  });

  it("the map still cannot touch unrelated checkout fields", () => {
    assert.doesNotMatch(picker, /getElementById|querySelector|FormData|\bform\w*\.reset\(|document\./);
  });
});
