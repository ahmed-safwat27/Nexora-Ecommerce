import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  cartSnapshotChanged,
  mergeCartItems,
  parseCartItems,
} from "../lib/cart-utils";
import type { CartItem } from "../lib/validators";

const baseItem: CartItem = {
  productId: "product-1",
  variantId: "11111111-1111-4111-8111-111111111111",
  sku: "PRODUCT-1-DEFAULT",
  variantName: "Default",
  name: "Product One",
  slug: "product-one",
  image: "/product-one.jpg",
  price: "10.00",
  quantity: 1,
};

describe("cart utilities", () => {
  it("merges matching quantities and retains unique products", () => {
    const guestItem = { ...baseItem, quantity: 2 };
    const secondItem = {
      ...baseItem,
      productId: "product-2",
      variantId: "22222222-2222-4222-8222-222222222222",
      sku: "PRODUCT-2-DEFAULT",
      name: "Product Two",
      slug: "product-two",
    };

    assert.deepEqual(mergeCartItems([baseItem], [guestItem, secondItem]), [
      { ...baseItem, quantity: 3 },
      secondItem,
    ]);
  });

  it("does not mutate either input cart", () => {
    const userItems = [{ ...baseItem }];
    const guestItems = [{ ...baseItem, quantity: 2 }];

    mergeCartItems(userItems, guestItems);

    assert.equal(userItems[0].quantity, 1);
    assert.equal(guestItems[0].quantity, 2);
  });

  it("keeps two variants of the same product as separate sellable units", () => {
    const otherVariant = {
      ...baseItem,
      variantId: "33333333-3333-4333-8333-333333333333",
      sku: "PRODUCT-1-BLUE",
      variantName: "Blue",
    };
    assert.deepEqual(mergeCartItems([baseItem], [otherVariant]), [baseItem, otherVariant]);
  });

  it("rejects malformed persisted cart data", () => {
    assert.deepEqual(parseCartItems(null), []);
    assert.deepEqual(parseCartItems([{ ...baseItem, quantity: 0 }]), []);
    assert.deepEqual(parseCartItems([baseItem]), [baseItem]);
  });

  it("detects authoritative price and total changes", () => {
    const totals = {
      itemsPrice: "10.00",
      shippingPrice: "5.99",
      taxPrice: "0.88",
      totalPrice: "16.87",
      discountPrice: "0.00",
      currency: "EGP",
      couponCode: null,
    };

    assert.equal(
      cartSnapshotChanged([baseItem], totals, { items: [baseItem], ...totals }),
      false,
    );
    assert.equal(
      cartSnapshotChanged([baseItem], totals, {
        items: [{ ...baseItem, price: "12.00" }],
        ...totals,
      }),
      true,
    );
    assert.equal(
      cartSnapshotChanged([baseItem], totals, {
        items: [baseItem],
        ...totals,
        totalPrice: "17.00",
      }),
      true,
    );
  });
});

describe("cart snapshot change detection (TASK-003 metadata refresh)", () => {
  const totals = { itemsPrice: "10.00", shippingPrice: "75.00", taxPrice: "0.00", totalPrice: "85.00", discountPrice: "0.00", currency: "EGP", couponCode: null };
  const snapshot = (item: CartItem) => ({ items: [item], ...totals });

  it("reports no change for an identical snapshot", () => {
    assert.equal(cartSnapshotChanged([baseItem], totals, snapshot({ ...baseItem })), false);
  });

  for (const [field, value] of [
    ["name", "Renamed Product"],
    ["slug", "renamed-product"],
    ["image", "/new-image.jpg"],
    ["sku", "NEW-SKU"],
    ["variantName", "Large"],
  ] as const) {
    it(`detects a display-only change to ${field} so the refreshed line gets persisted`, () => {
      assert.equal(cartSnapshotChanged([baseItem], totals, snapshot({ ...baseItem, [field]: value })), true);
    });
  }
});
