import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { describe } from "node:test";
import {
  decodeCartNotices,
  encodeCartNotices,
  isValidSessionCartId,
  mergeCartItems,
  parseCartItems,
  parseStoredCartItems,
} from "../lib/cart-utils";
import type { CartItem } from "../lib/validators";

const variantIds: Record<"a" | "b" | "c", CartItem["variantId"]> = { a: randomUUID(), b: randomUUID(), c: randomUUID() };

function item(variant: keyof typeof variantIds, quantity: number, product = "p1"): CartItem {
  return {
    productId: product,
    variantId: variantIds[variant],
    sku: `SKU-${variant}`,
    variantName: `Variant ${variant}`,
    name: `Product ${product}`,
    slug: `product-${product}`,
    image: "/img.jpg",
    price: "10.00",
    quantity,
  };
}

const quantities = (items: CartItem[]) => Object.fromEntries(items.map((i) => [i.sku, i.quantity]));

describe("mergeCartItems (merge policy)", () => {
  test("combines the same variant, keeps distinct variants, no duplicate entries", () => {
    // Account: A x2, B x1. Guest: A x3, C x2  =>  A x5, B x1, C x2
    const merged = mergeCartItems([item("a", 2), item("b", 1)], [item("a", 3), item("c", 2)]);
    assert.deepEqual(quantities(merged), { "SKU-a": 5, "SKU-b": 1, "SKU-c": 2 });
    assert.equal(merged.length, 3);
    assert.equal(new Set(merged.map((m) => m.variantId)).size, 3);
  });

  test("sums a variant that is listed twice in the ACCOUNT cart instead of dropping one entry", () => {
    const merged = mergeCartItems([item("a", 2), item("a", 1)], [item("b", 1)]);
    assert.deepEqual(quantities(merged), { "SKU-a": 3, "SKU-b": 1 });
  });

  test("sums a variant that is listed twice in the GUEST cart", () => {
    const merged = mergeCartItems([item("a", 1)], [item("a", 2), item("a", 4)]);
    assert.deepEqual(quantities(merged), { "SKU-a": 7 });
  });

  test("keeps different variants of the same product separate", () => {
    const merged = mergeCartItems([item("a", 1, "same")], [item("b", 1, "same")]);
    assert.equal(merged.length, 2);
  });

  test("an empty guest cart leaves the account cart unchanged; an empty account cart adopts the guest cart", () => {
    const account = [item("a", 2), item("b", 1)];
    assert.deepEqual(mergeCartItems(account, []), account);
    assert.deepEqual(mergeCartItems([], [item("c", 3)]), [item("c", 3)]);
  });
});

describe("parseStoredCartItems (lenient, cart paths only)", () => {
  test("drops only the malformed entry, not the whole cart", () => {
    const parsed = parseStoredCartItems([item("a", 2), { variantId: "not-a-uuid", quantity: -1 }, item("b", 1)]);
    assert.deepEqual(quantities(parsed), { "SKU-a": 2, "SKU-b": 1 });
  });

  test("returns an empty list for non-array or empty input", () => {
    for (const bad of [null, undefined, {}, "x", 7, []]) assert.deepEqual(parseStoredCartItems(bad), []);
  });

  test("checkout's strict parseCartItems is unchanged: one malformed entry still invalidates the list", () => {
    assert.deepEqual(parseCartItems([item("a", 2), { variantId: "not-a-uuid", quantity: -1 }]), []);
    assert.deepEqual(quantities(parseCartItems([item("a", 2), item("b", 1)])), { "SKU-a": 2, "SKU-b": 1 });
  });
});

describe("isValidSessionCartId (guest cookie shape)", () => {
  test("accepts exactly the identifiers this server issues", () => {
    assert.equal(isValidSessionCartId(`guest_${randomUUID()}`), true);
  });

  test("rejects account-cart ids, malformed values and non-strings", () => {
    const rejected = [`user_${randomUUID()}`, randomUUID(), "guest_", "guest_123", `guest_${randomUUID()}x`, ` guest_${randomUUID()}`, `guest_${randomUUID()}\n`, "x".repeat(5000), "", undefined, null, 42, {}];
    for (const value of rejected) assert.equal(isValidSessionCartId(value), false, String(value).slice(0, 40));
  });
});

describe("cart notices", () => {
  test("round-trips, trims and de-duplicates messages", () => {
    const raw = encodeCartNotices(["  Shirt quantity reduced to 4 ", "Shirt quantity reduced to 4", "Hat is unavailable"]);
    assert.ok(raw);
    assert.deepEqual(decodeCartNotices(raw), ["Shirt quantity reduced to 4", "Hat is unavailable"]);
  });

  test("produces nothing for empty input", () => {
    assert.equal(encodeCartNotices([]), null);
    assert.equal(encodeCartNotices(["", "   "]), null);
  });

  test("is bounded in count, length and cookie size, even for multi-byte text", () => {
    const many = Array.from({ length: 20 }, (_, i) => `${i} ` + "é".repeat(500));
    const raw = encodeCartNotices(many);
    assert.ok(raw);
    const decoded = decodeCartNotices(raw);
    assert.ok(decoded.length <= 5);
    assert.ok(decoded.every((m) => m.length <= 160));
    assert.ok(encodeURIComponent(raw).length <= 3000, "fits comfortably in a 4 KB cookie");
  });

  test("tolerates garbage and hostile cookie values", () => {
    for (const bad of [undefined, null, "", "not json", "{}", "123", '{"a":1}', '[1,2,{"x":1}]', "[null]", "[\"\", \"   \"]"]) assert.deepEqual(decodeCartNotices(bad as string | undefined), []);
    assert.deepEqual(decodeCartNotices('["ok", 5, null, "also ok"]'), ["ok", "also ok"]);
  });
});
