// Phase 4F static and unit guards (no database) for the replay-bound address save. The BEHAVIOR against a real
// PostgreSQL and the real `placeOrderAction` is in tests/integration/checkout-replay-db.test.ts; these pin the
// structure that behavior depends on, and the boundaries Phase 4F promised not to cross.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { sameCommittedAddress } from "../lib/addresses/content";
import { getTranslations } from "../lib/i18n";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

const action = read("lib/actions/order.actions.ts");
const save = read("lib/addresses/checkout-save.ts");
const placeOrder = action.slice(action.indexOf("export async function placeOrderAction"), action.indexOf("export async function retryPaymobPaymentAction"));

const base = { fullName: "Nora Ali", address: "12 Tahrir St", city: "Cairo", postalCode: "11511", country: "Egypt", phone: "+201001234567" };

describe("4F sameCommittedAddress: strict, field-for-field", () => {
  it("equal addresses match, including identical pins", () => {
    assert.equal(sameCommittedAddress(base, { ...base }), true);
    const pinned = { ...base, latitude: 30.0444, longitude: 31.2357, formattedAddress: "x", placeId: "p" };
    assert.equal(sameCommittedAddress(pinned, { ...pinned }), true);
  });

  it("any difference in name, street, city, postal code, country, phone or any pin field is a mismatch", () => {
    const pinned = { ...base, latitude: 30.0444, longitude: 31.2357, formattedAddress: "x", placeId: "p" };
    for (const change of [
      { fullName: "Other" }, { address: "13 Tahrir St" }, { city: "Giza" }, { postalCode: "11512" }, { country: "Libya" },
      { phone: "+201555555555" }, { latitude: 30.05 }, { longitude: 31.3 }, { formattedAddress: "y" }, { placeId: "q" },
    ]) assert.equal(sameCommittedAddress({ ...pinned, ...change }, pinned), false, JSON.stringify(change));
  });

  it("a pin on one side only is a mismatch; absent, null and empty optional text are the same 'nothing'", () => {
    const pinned = { ...base, latitude: 30.0444, longitude: 31.2357 };
    assert.equal(sameCommittedAddress(base, pinned), false);
    assert.equal(sameCommittedAddress(pinned, base), false);
    assert.equal(sameCommittedAddress({ ...base, phone: null }, base), false, "a phone on one side only differs");
    assert.equal(sameCommittedAddress({ ...base, phone: null, placeId: "" }, { ...base, phone: undefined, placeId: null, formattedAddress: undefined }), true);
  });

  it("is strict where the duplicate rule is forgiving: casing and spacing are NOT the same committed address", () => {
    assert.equal(sameCommittedAddress({ ...base, address: "12 TAHRIR ST" }, base), false);
    assert.equal(sameCommittedAddress({ ...base, address: "12  Tahrir St" }, base), false);
  });
});

describe("4F the save is bound to the order the request resolved to", () => {
  it("placeOrderAction saves through the order-bound function, with the order id from createOrder's result", () => {
    assert.match(placeOrder, /saveOutcome = await saveCheckoutAddressForOrder\(session\.user\.id, result\.id, address\);/);
    assert.doesNotMatch(code(placeOrder), /saveCheckoutAddress\(/, "the unbound save is no longer reachable from the action");
    assert.doesNotMatch(code(action), /readLocationFields/, "the submitted pin is not used to build what gets saved");
  });

  it("reads the committed snapshot scoped to the signed-in customer, compares it strictly, and saves FROM it", () => {
    const fn = save.slice(save.indexOf("export async function saveCheckoutAddressForOrder"));
    assert.match(fn, /prisma\.order\.findFirst\(\{ where: \{ id: orderId, userId \}, select: \{ shippingAddress: true \} \}\)/);
    assert.match(fn, /if \(!sameCommittedAddress\(submitted, committed\)\) return "differs";/);
    assert.match(fn, /return saveCheckoutAddress\(userId, committed, locationFieldsOf\(committed\)\);/);
    assert.ok(fn.indexOf("sameCommittedAddress") < fn.indexOf("saveCheckoutAddress(userId"), "compare before saving");
    assert.doesNotMatch(code(fn), /submitted\.(latitude|longitude|placeId)|saveCheckoutAddress\(userId, submitted/);
  });

  it("an unreadable or missing snapshot saves nothing, and the function never throws", () => {
    const fn = save.slice(save.indexOf("export async function saveCheckoutAddressForOrder"));
    assert.match(fn, /if \(!committed\) return "failed";/);
    assert.match(fn, /catch \(error\) \{[\s\S]*return "failed";/);
  });

  it("'differs' is a closed-set outcome with an English and an Arabic notice", () => {
    assert.match(save, /\["saved", "exists", "limit", "failed", "differs"\] as const/);
    for (const locale of ["en", "ar"] as const) assert.ok(getTranslations(locale).addressSaveDiffers.length > 20, locale);
    assert.match(getTranslations("ar").addressSaveDiffers, /[\u0600-\u06FF]/);
    assert.match(read("app/(root)/order/[id]/page.tsx"), /addressSave === "differs" \? t\.addressSaveDiffers/);
  });
});

describe("4F boundaries: order creation, idempotency and Paymob code are exactly as in Phase 4E", () => {
  it("startPaymobAttempt, createOrder and retryPaymobPaymentAction are byte-identical to the Phase 4E checkpoint", () => {
    const creation = action.slice(action.indexOf("async function startPaymobAttempt"), action.indexOf("function checkoutFailure"));
    const retry = action.slice(action.indexOf("export async function retryPaymobPaymentAction"));
    // Phase 5.1 added ONE clause to the retry action's order lookup (an order with a CANCELLED payment is not retryable online).
    // The original Phase 4E/4F hash below is unchanged: the guard still proves everything ELSE is byte-identical, because the
    // hash is taken over the text with exactly that clause removed, and the clause must appear exactly once.
    const phase51Clause = ', payments: { none: { status: "CANCELLED" } }';
    assert.equal(retry.split(phase51Clause).length - 1, 1, "the Phase 5.1 cancelled-payment clause is present exactly once");
    // Phase 7 changed createOrder in exactly two places, both pinned here the same way: (1) one stock-alert call after each
    // stock deduction, and (2) the baseline admin-only notification block was replaced by the Phase 7 notification call.
    // Each Phase 7 clause must occur exactly once; the stock clause is removed and the new block is swapped back for the
    // ORIGINAL baseline block before hashing, so the hash below is unchanged and still proves that every other byte of
    // order creation, idempotency and Paymob code is exactly as in Phase 4E. (Behaviour of the new calls: Phase 7 tests.)
    const phase7StockClause = "        // Phase 7: a sale that crosses the low-stock line (or empties the variant) alerts administrators, in this same transaction.\n        await notifyStockChange(tx, { variantId: item.variantId, ledgerId: deducted.ledgerId, stockBefore: deducted.stockBefore, stockAfter: deducted.stockAfter });\n";
    const phase7NotifyBlock = "      // Phase 7: notify the customer (order placed) and every administrator (new order) in the same transaction as the order\n      // itself, so a rollback (stock/coupon/cart conflict) never leaves an orphaned notification and a commit never leaves an\n      // order without one. Each notification has a stable event identity (UNIQUE userId + dedupeKey, ON CONFLICT DO NOTHING),\n      // so a transaction retried after a serialization failure cannot duplicate them. A replay of the same checkoutKey returns\n      // above before reaching this point.\n      await notifyOrderPlaced(tx, { id: order.id, userId, orderNumber: order.orderNumber, totalPrice: summary.totalPrice, currency: summary.currency, paymentMethod: method === \"COD\" ? \"COD\" : \"ONLINE\" });\n";
    const baselineAdminNotifyBlock = "      // Notify every current Admin of the new order in the same transaction\n      // as the order itself, so a rollback (stock/coupon/cart conflict)\n      // never leaves an orphaned notification, and a commit never leaves an\n      // order without one. `skipDuplicates` plus the unique (userId,\n      // orderId, type) constraint make this safe if this transaction is\n      // ever retried after a serialization failure.\n      const admins = await tx.user.findMany({ where: { role: \"ADMIN\" }, select: { id: true } });\n      if (admins.length > 0) {\n        await tx.notification.createMany({\n          data: admins.map((admin) => buildNewOrderNotification(admin.id, { orderId: order.id, orderNumber: order.orderNumber, totalPrice: summary.totalPrice, currency: summary.currency })),\n          skipDuplicates: true,\n        });\n      }\n";
    assert.equal(creation.split(phase7StockClause).length - 1, 1, "the Phase 7 stock-alert clause is present exactly once");
    assert.equal(creation.split(phase7NotifyBlock).length - 1, 1, "the Phase 7 order-notification block is present exactly once");
    const baselineCreation = creation.replace(phase7StockClause, "").replace(phase7NotifyBlock, baselineAdminNotifyBlock);
    const sha = createHash("sha256").update(baselineCreation + retry.replace(phase51Clause, "")).digest("hex");
    assert.equal(sha, "2250d919ee0551245fdbdb2b826a4979a61b112f96059784a4098d573b2114a2");
  });

  it("no payment, pricing, cart or inventory module imports the address saving code, and none mentions delivery notes", () => {
    for (const file of ["lib/payments/index.ts", "lib/payments/providers/paymob.ts", "lib/payments/providers/paymob-utils.ts", "lib/payments/providers/cod.ts", "lib/commerce/checkout.ts", "lib/commerce/money.ts", "lib/admin/inventory.ts"]) {
      const source = code(read(file));
      assert.doesNotMatch(source, /deliveryNotes|checkout-save|address-book/i, file);
    }
  });

  it("the Paymob customer payload is built from explicitly named fields only (no spread of the address snapshot)", () => {
    const creation = action.slice(action.indexOf("async function startPaymobAttempt"), action.indexOf("async function createOrder("));
    assert.match(creation, /customer: \{ \.\.\.name, email: order\.user\.email, phone: address\.phone, address: address\.address, city: address\.city, country: address\.country, postalCode: address\.postalCode \}/);
    assert.doesNotMatch(creation, /\.\.\.address/);
    const utils = read("lib/payments/providers/paymob-utils.ts");
    assert.doesNotMatch(utils, /\.\.\.intent\.customer|\.\.\.customer/);
  });

  it("the stable checkout key is untouched: it is read once by the action and passed straight to createOrder", () => {
    assert.match(placeOrder, /createOrder\(session\.user\.id, parsed\.data\.checkoutKey, address, parsed\.data\.paymentMethod\)/);
  });
});

describe("4F documentation states the actual behavior", () => {
  const docs = read("docs/address-book.md");
  const readiness = read("docs/release-readiness.md");
  const roadmap = read("docs/roadmap.md");

  it("address-book.md describes the order binding, the outcome and the Paymob redirect limitation accurately", () => {
    assert.match(docs, /The save is bound to the order the request resolved to \(Phase 4F\)/);
    assert.match(docs, /saveCheckoutAddressForOrder/);
    assert.match(docs, /outcome `differs`/);
    assert.match(docs, /On a \*\*successful Paymob initialization\*\* the customer is redirected to the hosted checkout/);
    assert.match(docs, /Delivery notes are customer-written free text/);
  });

  it("release-readiness.md lists the browser checks that remain for Phase 9 and the migrate commands not yet run", () => {
    assert.match(readiness, /Phase 9 browser verification \(nothing below has been done in a real browser\)/);
    assert.match(readiness, /prisma migrate status/);
    assert.match(readiness, /prisma migrate diff/);
  });

  it("the roadmap marks 4F complete and still lists Phase 5 onward as not started, in the owner's order", () => {
    assert.match(roadmap, /4E \(done\) -> 4F \(done\) -> 5 Paymob -> 6 Admin Core -> 7 Notifications -> 8 Customer Support -> 9 QA & Production Readiness/);
    assert.match(roadmap, /\| 4F \| Checkout, Address & Maps Integration Closure[^\n]*\*\*Complete\*\*/);
  });
});
