import { cartItemSchema, type CartItem } from "@/lib/validators";

/** Parse persisted JSON cart items before using them in application logic. */
export function parseCartItems(items: unknown): CartItem[] {
  const result = cartItemSchema.array().safeParse(items);
  return result.success ? result.data : [];
}

/** Merge a guest cart into a user cart without mutating either input. */
export function mergeCartItems(
  userItems: CartItem[],
  guestItems: CartItem[],
): CartItem[] {
  const merged = new Map(
    userItems.map((item) => [item.variantId, { ...item }]),
  );

  for (const guestItem of guestItems) {
    const existing = merged.get(guestItem.variantId);

    merged.set(
      guestItem.variantId,
      existing
        ? { ...existing, quantity: existing.quantity + guestItem.quantity }
        : { ...guestItem },
    );
  }

  return Array.from(merged.values());
}

type CartSnapshot = {
  items: CartItem[];
  itemsPrice: string;
  shippingPrice: string;
  taxPrice: string;
  totalPrice: string;
  discountPrice: string;
  currency: string;
  couponCode: string | null;
};

/** Determine whether authoritative recalculation produced a new cart snapshot. */
export function cartSnapshotChanged(
  persistedItems: unknown,
  persistedTotals: Omit<CartSnapshot, "items">,
  next: CartSnapshot,
): boolean {
  return (
    JSON.stringify(parseCartItems(persistedItems)) !== JSON.stringify(next.items) ||
    persistedTotals.itemsPrice !== next.itemsPrice ||
    persistedTotals.shippingPrice !== next.shippingPrice ||
    persistedTotals.taxPrice !== next.taxPrice ||
    persistedTotals.totalPrice !== next.totalPrice ||
    persistedTotals.discountPrice !== next.discountPrice ||
    persistedTotals.currency !== next.currency ||
    persistedTotals.couponCode !== next.couponCode
  );
}
