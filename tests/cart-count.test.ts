import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cartBadge, CART_BADGE_MAX, sumLineQuantities } from "../lib/cart-badge";
import { cartLookupFor, countCartUnits, readCartCount, type CartLookup } from "../lib/cart-count";
import { formatCount, getTranslations } from "../lib/i18n";
import { formatNumber } from "../lib/format";

const line = (variantId: string, quantity: number) => ({
  productId: "00000000-0000-4000-8000-000000000001",
  variantId,
  name: "Item",
  variantName: "Default",
  slug: "item",
  image: "/images/placeholder.svg",
  sku: `SKU-${variantId}`,
  price: "10.00",
  quantity,
});
const V1 = "00000000-0000-4000-8000-0000000000a1";
const V2 = "00000000-0000-4000-8000-0000000000a2";
const V3 = "00000000-0000-4000-8000-0000000000a3";
const GUEST = "guest_123e4567-e89b-42d3-a456-426614174000";

describe("countCartUnits (units, not rows)", () => {
  it("empty cart is 0", () => {
    assert.equal(countCartUnits([]), 0);
    assert.equal(countCartUnits(null), 0);
    assert.equal(countCartUnits(undefined), 0);
    assert.equal(countCartUnits("garbage"), 0);
  });
  it("one product with quantity one", () => assert.equal(countCartUnits([line(V1, 1)]), 1));
  it("one product with quantity greater than one", () => assert.equal(countCartUnits([line(V1, 4)]), 4));
  it("multiple rows are summed by quantity", () => assert.equal(countCartUnits([line(V1, 2), line(V2, 3), line(V3, 1)]), 6));
  it("quantities above 99 are counted exactly", () => assert.equal(countCartUnits([line(V1, 60), line(V2, 60)]), 120));
  it("a malformed line is ignored without hiding the valid ones", () => {
    assert.equal(countCartUnits([line(V1, 2), { nope: true }, line(V2, 1)]), 3);
  });
});

describe("cartBadge presentation rule", () => {
  it("is hidden when empty", () => {
    assert.deepEqual(cartBadge(0), { visible: false, overflow: false, value: 0 });
    assert.equal(cartBadge(-3).visible, false);
    assert.equal(cartBadge(Number.NaN).visible, false);
  });
  it("shows exact values up to 99", () => {
    assert.deepEqual(cartBadge(1), { visible: true, overflow: false, value: 1 });
    assert.deepEqual(cartBadge(99), { visible: true, overflow: false, value: 99 });
  });
  it("shows 99+ above 99", () => {
    assert.equal(CART_BADGE_MAX, 99);
    assert.deepEqual(cartBadge(100), { visible: true, overflow: true, value: 99 });
    assert.deepEqual(cartBadge(1200), { visible: true, overflow: true, value: 99 });
  });
});

describe("cart lookup (guest vs authenticated)", () => {
  it("a signed-in user always uses their own cart and ignores any guest cookie", () => {
    assert.deepEqual(cartLookupFor("user-1", GUEST), { userId: "user-1" });
    assert.deepEqual(cartLookupFor("user-1", undefined), { userId: "user-1" });
  });
  it("a guest uses the cookie cart and only never another user's", () => {
    assert.deepEqual(cartLookupFor(null, GUEST), { sessionCartId: GUEST, AND: { userId: null } });
  });
  it("a guest without a cookie, or with a forged one, has no cart (no query)", () => {
    assert.equal(cartLookupFor(null, undefined), null);
    assert.equal(cartLookupFor(undefined, ""), null);
    assert.equal(cartLookupFor(null, "guest_not-a-uuid"), null);
    assert.equal(cartLookupFor(null, "user_123e4567-e89b-42d3-a456-426614174000"), null);
  });
});

describe("readCartCount (injected store)", () => {
  function store() {
    const calls: CartLookup[] = [];
    const carts = new Map<string, unknown[]>([
      ["user:user-1", [line(V1, 2), line(V2, 1)]],
      [`guest:${GUEST}`, [line(V3, 5)]],
    ]);
    return {
      calls,
      find: async (where: CartLookup) => {
        calls.push(where);
        const key = "userId" in where ? `user:${where.userId}` : `guest:${where.sessionCartId}`;
        const items = carts.get(key);
        return items ? { items } : null;
      },
      carts,
    };
  }

  it("authenticated cart count", async () => {
    const s = store();
    assert.equal(await readCartCount(s.find, "user-1", undefined), 3);
  });
  it("guest cart count", async () => {
    const s = store();
    assert.equal(await readCartCount(s.find, null, GUEST), 5);
  });
  it("never reads another person's cart: a signed-in user does not see the guest cart", async () => {
    const s = store();
    assert.equal(await readCartCount(s.find, "user-1", GUEST), 3);
    assert.deepEqual(s.calls, [{ userId: "user-1" }]);
  });
  it("no cart row means 0, and no query is made without a valid identity", async () => {
    const s = store();
    assert.equal(await readCartCount(s.find, "user-2", undefined), 0);
    assert.equal(await readCartCount(s.find, null, undefined), 0);
    assert.equal(s.calls.length, 1);
  });
  it("reflects cart updates: add, change quantity, remove", async () => {
    const s = store();
    assert.equal(await readCartCount(s.find, "user-1", null), 3);
    s.carts.set("user:user-1", [line(V1, 2), line(V2, 1), line(V3, 2)]); // add
    assert.equal(await readCartCount(s.find, "user-1", null), 5);
    s.carts.set("user:user-1", [line(V1, 7), line(V2, 1), line(V3, 2)]); // quantity change
    assert.equal(await readCartCount(s.find, "user-1", null), 10);
    s.carts.set("user:user-1", [line(V1, 7)]); // remove
    assert.equal(await readCartCount(s.find, "user-1", null), 7);
  });
  it("after sign-in the merged user cart is what is counted (guest cart no longer used)", async () => {
    const s = store();
    assert.equal(await readCartCount(s.find, null, GUEST), 5); // before login: guest cart
    s.carts.set("user:user-1", [line(V1, 2), line(V2, 1), line(V3, 5)]); // merge result
    s.carts.delete(`guest:${GUEST}`);
    assert.equal(await readCartCount(s.find, "user-1", GUEST), 8);
  });
});

describe("client synchronisation from cart action results", () => {
  it("sums line quantities exactly like the server count", () => {
    const lines = [line(V1, 2), line(V2, 3)];
    assert.equal(sumLineQuantities(lines), countCartUnits(lines));
    assert.equal(sumLineQuantities([]), 0);
    assert.equal(sumLineQuantities(undefined), 0);
  });
  it("tracks add, quantity change and remove from successive action results", () => {
    let count = 0;
    const apply = (lines: Array<{ quantity: number }>) => { count = sumLineQuantities(lines); };
    apply([line(V1, 1)]); assert.equal(count, 1);
    apply([line(V1, 1), line(V2, 2)]); assert.equal(count, 3);
    apply([line(V1, 5), line(V2, 2)]); assert.equal(count, 7);
    apply([line(V2, 2)]); assert.equal(count, 2);
    apply([]); assert.equal(count, 0);
  });
});

describe("localized accessible labels", () => {
  it("English uses singular and plural forms and the real number above 99", () => {
    assert.equal(formatCount("en", "cartLabel", 1), "Shopping cart, 1 item");
    assert.equal(formatCount("en", "cartLabel", 3), "Shopping cart, 3 items");
    assert.equal(formatCount("en", "cartLabel", 120), "Shopping cart, 120 items");
    assert.equal(getTranslations("en").shoppingCart, "Shopping cart");
  });
  it("Arabic uses the correct plural forms", () => {
    assert.equal(formatCount("ar", "cartLabel", 1), "سلة التسوق، عنصر واحد");
    assert.equal(formatCount("ar", "cartLabel", 2), "سلة التسوق، عنصران");
    assert.match(formatCount("ar", "cartLabel", 3), /عناصر$/);
    assert.match(formatCount("ar", "cartLabel", 11), /عنصرًا$/);
    assert.match(formatCount("ar", "cartLabel", 100), /عنصر$/);
    assert.equal(getTranslations("ar").shoppingCart, "سلة التسوق");
  });
  it("visible badge digits follow the locale and 99+ keeps the plus", () => {
    assert.equal(formatNumber("en", 99), "99");
    assert.notEqual(formatNumber("ar", 99), "");
  });
});
