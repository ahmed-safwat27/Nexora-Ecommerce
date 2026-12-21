// Phase 4E static guards (no database): the security boundaries and wiring rules that are easy to break by
// accident. The BEHAVIOR is proven in tests/checkout-saved-addresses.test.ts and
// tests/integration/checkout-addresses-db.test.ts; these tests pin the structure that behavior depends on.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
/** Source without comments, so rules about CODE are not tripped by words in explanations. */
const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const action = read("lib/actions/order.actions.ts");
const form = read("components/checkout/checkout-form.tsx");
const picker = read("components/checkout/saved-address-picker.tsx");
const page = read("app/(root)/checkout/page.tsx");
const book = read("lib/addresses/address-book.ts");
const save = read("lib/addresses/checkout-save.ts");
const orderPage = read("app/(root)/order/[id]/page.tsx");
const adminOrderPage = read("app/(root)/admin/orders/[id]/page.tsx");

/** The placeOrderAction function body. */
const placeOrder = action.slice(action.indexOf("export async function placeOrderAction"), action.indexOf("export async function retryPaymobPaymentAction"));

describe("4E ownership: a submitted saved-address id is a claim that is verified server-side", () => {
  it("the user id comes only from the session; nothing reads a user id from the form", () => {
    assert.match(placeOrder, /const session = await auth\(\);/);
    assert.doesNotMatch(code(action), /formData\.get\("(userId|user|ownerId|addressOwner)"\)/);
    assert.doesNotMatch(code(book + save), /formData/);
  });

  it("validates the id format, loads it scoped to the session user, and fails with one generic message before any order work", () => {
    const check = placeOrder.indexOf('formData.get("savedAddressId")');
    const create = placeOrder.indexOf("createOrder(");
    assert.ok(check > 0 && create > check, "the id is verified before the order is created");
    assert.match(placeOrder, /addressIdSchema\.safeParse\(rawSavedAddressId\)/);
    assert.match(placeOrder, /getAddress\(session\.user\.id, savedAddressId\.data\)/);
    assert.match(placeOrder, /if \(!owned\) return checkoutFailure\(formData, "We couldn't find that address\."\);/);
    // The same message for malformed, missing and foreign ids: nothing distinguishes them.
    assert.equal((placeOrder.match(/couldn't find that address/g) ?? []).length, 1);
  });

  it("the verified record never supplies the order's address: the snapshot is the validated form, edits included", () => {
    assert.match(placeOrder, /const baseAddress = shippingAddressSchema\.parse\(parsed\.data\);/);
    const afterCheck = placeOrder.slice(placeOrder.indexOf("const owned"));
    // `owned` is only used for the existence check.
    assert.equal((code(afterCheck).match(/\bowned\b/g) ?? []).length, 2);
  });

  it("getAddress is scoped by the owner in the query itself (a foreign id matches no row)", () => {
    const fn = book.slice(book.indexOf("export async function getAddress"), book.indexOf("export type SaveIfNewResult"));
    assert.match(fn, /findFirst\(\{ where: \{ id: addressId, userId \} \}\)/);
  });

  it("the browser only receives AddressView: no user id, no dates", () => {
    const mapping = read("lib/addresses/mapping.ts");
    const view = mapping.slice(mapping.indexOf("export type AddressView"), mapping.indexOf("function locationOf"));
    assert.doesNotMatch(view, /userId|createdAt|updatedAt/);
  });
});

describe("4E explicit save: opt-in, after the order, never an overwrite", () => {
  it("is requested only by saveAddress=true (the checked box) and runs after the order was created", () => {
    assert.match(placeOrder, /if \(formData\.get\("saveAddress"\) === "true"\)/);
    assert.ok(placeOrder.indexOf("saveCheckoutAddressForOrder(") > placeOrder.indexOf("result = await createOrder("), "saving happens after the order exists");
    assert.ok(placeOrder.indexOf("saveCheckoutAddressForOrder(") < placeOrder.indexOf("redirect(result.redirectUrl"));
  });

  it("the save outcome can neither throw into the order nor change it: it is caught, closed-set, and display-only", () => {
    assert.match(save, /export const CHECKOUT_SAVE_OUTCOMES = \["saved", "exists", "limit", "failed", "differs"\] as const;/);
    assert.match(save, /try \{[\s\S]*saveAddressIfNew[\s\S]*\} catch \(error\) \{[\s\S]*return "failed";/);
    // Phase 4F: the module may READ the committed order snapshot (to bind the save to it) but never writes an order.
    assert.doesNotMatch(code(save), /order\.(create|update|updateMany|delete|deleteMany|upsert)\(/);
    assert.match(orderPage, /isCheckoutSaveOutcome\(addressSaveParam\)/);
    assert.doesNotMatch(code(save), /console\./);
  });

  it("saveAddressIfNew never updates a row, never touches the default of an existing book, and detects duplicates before the limit", () => {
    const fn = book.slice(book.indexOf("export async function saveAddressIfNew"), book.indexOf("export async function createAddress"));
    assert.doesNotMatch(code(fn), /\.update\(|\.updateMany\(|\.delete\(|\.upsert\(/);
    assert.match(fn, /isDefault: rows\.length === 0/);
    assert.match(fn, /return withUserLock\(userId/);
    assert.ok(fn.indexOf("findDuplicateAddress") < fn.indexOf("MAX_ADDRESSES_PER_USER"), "duplicate check first, then the limit");
  });

  it("the saved address is the validated order address, and delivery notes are never part of it", () => {
    assert.match(save, /addressBookSchema\.safeParse\(\{[\s\S]*fullName: address\.fullName[\s\S]*phone: address\.phone,\s*\}\)/);
    assert.doesNotMatch(code(save), /deliveryNotes/);
    assert.doesNotMatch(code(book), /deliveryNotes/);
  });

  it("the order flow still never writes the checkout address back to the address book or the legacy column on its own", () => {
    const create = action.slice(action.indexOf("async function createOrder("), action.indexOf("function checkoutFailure"));
    assert.doesNotMatch(code(create), /address\.(create|update|upsert)|user\.update|saveAddressIfNew|saveCheckoutAddress/);
  });
});

describe("4E checkout form wiring", () => {
  it("the map picker is re-created with a fresh seed pin on every selection change, so a pin can never outlive its address", () => {
    assert.match(form, /<LocationPicker\s+key=\{pickerSeed\.epoch\}\s+initialLocation=\{pickerSeed\.location\}/);
    const choose = form.slice(form.indexOf("function chooseAddress"), form.indexOf("function selectPayment"));
    assert.match(choose, /dispatch\(\{ type: "applyAddress", values: next \}\)/);
    assert.match(choose, /setPickerSeed\(\(current\) => \(\{ epoch: current\.epoch \+ 1, location: choice \? locationOfAddress\(choice\) : undefined \}\)\)/);
    assert.match(choose, /setSelectedId\(choice\?\.id \?\? null\)/);
    assert.match(choose, /setSaveAddress\(false\)/);
  });

  it("saving is never pre-checked and the box is a native named checkbox with an explicit value", () => {
    assert.match(form, /useState\(false\)/);
    assert.match(form, /name="saveAddress"\s+value="true"\s+checked=\{saveAddress\}/);
    assert.doesNotMatch(form, /defaultChecked|saveAddress.*true\)\s*;?\s*$/m);
    assert.match(form, /\{offerSave \? \(/);
  });

  it("submits the selected id as a hidden field, and the idempotency key is still held in state", () => {
    assert.match(form, /<input type="hidden" name="savedAddressId" value=\{selectedId \?\? ""\} \/>/);
    assert.match(form, /const \[stableCheckoutKey\] = useState\(checkoutKey\);/);
    assert.match(form, /<input type="hidden" name="checkoutKey" value=\{stableCheckoutKey\} \/>/);
  });

  it("delivery notes: a controlled, length-limited textarea that follows the text direction, with an accessible description", () => {
    assert.match(form, /name="deliveryNotes"/);
    assert.match(form, /dir="auto"/);
    assert.match(form, /maxLength=\{DELIVERY_NOTES_MAX_LENGTH\}/);
    assert.match(form, /value=\{values\.deliveryNotes\}/);
    assert.match(form, /aria-describedby=\{`deliveryNotes-help/);
  });

  it("the form's own state model, submit takeover and double-submit guard are unchanged", () => {
    assert.match(form, /useReducer\(checkoutFormReducer, null, \(\) => initialCheckoutValues\(address, state\.values\)\)/);
    assert.match(form, /startTransition\(\(\) => formAction\(data\)\)/);
    assert.match(form, /submittingRef\.current = true/);
  });

  it("the picker is a plain radio group and reports the choice: it never calls an action or writes to the address book", () => {
    assert.match(picker, /role="radiogroup"/);
    assert.doesNotMatch(code(picker), /Action\b|fetch\(|prisma|useActionState/);
    assert.match(picker, /dir="auto"/);
    assert.doesNotMatch(code(picker), /\b(?:ml|mr|pl|pr|left|right)-\d/, "logical layout only: it must not break RTL");
  });

  it("the checkout page loads addresses through the session-scoped server read and keeps the legacy fallback inside it", () => {
    assert.match(page, /getCheckoutAddressState\(session\.user\.id\)/);
    assert.doesNotMatch(code(page), /getSavedAddress|User\.address|prisma/);
    const state = book.slice(book.indexOf("export async function getCheckoutAddressState"));
    assert.match(state, /const prefill = initial \? addressViewToShipping\(initial\) : await getSavedAddress\(userId\);/);
  });
});

describe("4E order snapshots and display", () => {
  it("delivery notes travel only through the immutable shippingAddress JSON, with no new column", () => {
    assert.match(read("lib/validators.ts"), /deliveryNotes: deliveryNotesSchema,/);
    assert.doesNotMatch(read("prisma/schema.prisma"), /deliveryNotes/i);
    assert.match(action, /deliveryNotes: formData\.get\("deliveryNotes"\)/);
  });

  it("customer and admin order pages render notes as escaped text that keeps line breaks, and tolerate their absence", () => {
    for (const page of [orderPage, adminOrderPage]) {
      assert.match(page, /address\.data\.deliveryNotes \?/);
      assert.match(page, /whitespace-pre-line/);
      assert.doesNotMatch(code(page), /dangerouslySetInnerHTML/);
    }
  });

  it("Paymob receives the same payload as before: delivery notes are not forwarded to the provider", () => {
    const paymob = action.slice(action.indexOf("async function startPaymobAttempt"), action.indexOf("async function createOrder("));
    assert.doesNotMatch(paymob, /deliveryNotes/);
  });
});

describe("4E scope: no migration, no schema change, nothing deferred pulled in", () => {
  it("Phase 4E and 4F added no migration: only the explicitly listed later-phase migrations sort after the Phase 4D address-book migration", () => {
    // Track B / AI-1: this used to assert "the newest migration is the Phase 4D migration", which breaks for ANY later phase.
    // The intent (no migration sneaks in unnoticed) is kept as an allow-list: each later phase adds its own migration here
    // as a deliberate, reviewed step. Track A (Phases 6, 6.1, 7, 8) and Track B (AI-1, AI-1.1, AI-2) entries are both listed;
    // Phase 9 + AI-2.1 added none. Sorted order is lexicographic, so the Track B "20261213090000_ai_anonymous_sessions" sorts
    // before the Track A "20261213090000_payment_reconciliation_and_refunds" (same timestamp prefix, different suffix).
    const LATER_PHASE_MIGRATIONS = [
      "20261205090000_ai_foundation",
      "20261206090000_ai_quota_reservations",
      "20261213090000_ai_anonymous_sessions",
      "20261213090000_payment_reconciliation_and_refunds",
      "20261215090000_refund_recording_operations",
      "20261215091000_reconciliation_note_checks",
      "20261216090000_notification_types",
      "20261216091000_notification_infrastructure",
      "20261217090000_support_types",
      "20261217091000_support_customer_conversations",
    ];
    const folders = readdirSync(new URL("../prisma/migrations", import.meta.url), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
    const index = folders.indexOf("20261128090000_add_address_book");
    assert.ok(index >= 0, "the Phase 4D migration is present");
    assert.deepEqual(folders.slice(index + 1), LATER_PHASE_MIGRATIONS);
  });

  it("the rollout and recovery scripts and the Phase 4D migration are untouched by this phase (still pinned by the 4D.1 guards)", () => {
    const rollout = read("tests/address-rollout-guards.test.ts");
    assert.match(rollout, /b49633dd409d663be79432b091ef5356fe841833b6d9570f2bf1c7258a5d842d/);
  });

  it("no AI or Phase 4F/5 code was introduced", () => {
    const pkg = read("package.json");
    assert.doesNotMatch(pkg, /openai|anthropic|@ai-sdk|langchain|pgvector/i);
    for (const file of [action, form, picker, save]) assert.doesNotMatch(code(file), /\b(openai|anthropic|embedding)\b/i);
  });
});
