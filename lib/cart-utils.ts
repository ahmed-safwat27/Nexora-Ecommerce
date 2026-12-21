import { SESSION_CART_ID_PATTERN } from "@/lib/constants/cart";
import { cartItemSchema, type CartItem } from "@/lib/validators";

/** Parse persisted JSON cart items before using them in application logic. */
export function parseCartItems(items: unknown): CartItem[] {
  const result = cartItemSchema.array().safeParse(items);
  return result.success ? result.data : [];
}

/**
 * Lenient variant for the cart's own read/modify/write paths (cart actions and
 * the sign-in merge). Items are validated one by one so a single malformed
 * entry is dropped on its own instead of making the whole cart look empty and
 * then being persisted that way. Checkout deliberately keeps using the strict
 * `parseCartItems`.
 */
export function parseStoredCartItems(items: unknown): CartItem[] {
  if (!Array.isArray(items)) return [];
  const valid: CartItem[] = [];
  for (const raw of items) {
    const result = cartItemSchema.safeParse(raw);
    if (result.success) valid.push(result.data);
  }
  return valid;
}

/**
 * Merge a guest cart into a user cart without mutating either input.
 * Entries are keyed by variant: quantities of the same variant are summed (also
 * when one cart lists a variant twice), different variants stay separate, and
 * the account cart's entry (and order) wins for display data.
 */
export function mergeCartItems(
  userItems: CartItem[],
  guestItems: CartItem[],
): CartItem[] {
  const merged = new Map<string, CartItem>();

  for (const item of [...userItems, ...guestItems]) {
    const existing = merged.get(item.variantId);
    merged.set(
      item.variantId,
      existing ? { ...existing, quantity: existing.quantity + item.quantity } : { ...item },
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
    JSON.stringify(parseStoredCartItems(persistedItems)) !== JSON.stringify(next.items) ||
    persistedTotals.itemsPrice !== next.itemsPrice ||
    persistedTotals.shippingPrice !== next.shippingPrice ||
    persistedTotals.taxPrice !== next.taxPrice ||
    persistedTotals.totalPrice !== next.totalPrice ||
    persistedTotals.discountPrice !== next.discountPrice ||
    persistedTotals.currency !== next.currency ||
    persistedTotals.couponCode !== next.couponCode
  );
}

/** A guest cart identifier must look exactly like one this server issued. */
export function isValidSessionCartId(value: unknown): value is string {
  return typeof value === "string" && SESSION_CART_ID_PATTERN.test(value);
}

const MAX_CART_NOTICES = 5;
const MAX_CART_NOTICE_LENGTH = 160;
const MAX_CART_NOTICE_COOKIE_BYTES = 3000;

/**
 * Cart notices explain changes the customer did not make themselves (quantity
 * reduced to stock, item removed, coupon dropped...) when they happen outside
 * a request that can show them, e.g. during sign-in. They travel in a
 * short-lived cookie that the next cart read consumes. Output is bounded so it
 * always fits in a cookie.
 */
export function encodeCartNotices(messages: string[]): string | null {
  const unique = Array.from(new Set(messages.map((m) => m.trim()).filter(Boolean)));
  const bounded = unique.slice(0, MAX_CART_NOTICES).map((m) => m.slice(0, MAX_CART_NOTICE_LENGTH));
  while (bounded.length > 0 && encodeURIComponent(JSON.stringify(bounded)).length > MAX_CART_NOTICE_COOKIE_BYTES) bounded.pop();
  return bounded.length > 0 ? JSON.stringify(bounded) : null;
}

/** Tolerant inverse of encodeCartNotices: anything unexpected yields no notices. */
export function decodeCartNotices(raw: string | undefined | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((m): m is string => typeof m === "string" && m.trim().length > 0)
      .slice(0, MAX_CART_NOTICES)
      .map((m) => m.slice(0, MAX_CART_NOTICE_LENGTH));
  } catch {
    return [];
  }
}

/** Recalculate cart totals and validate exact sellable variants. */
