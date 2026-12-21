export { CART_BADGE_MAX, cartBadge, sumLineQuantities, type CartBadge } from "@/lib/cart-badge";
import { isValidSessionCartId, parseStoredCartItems } from "@/lib/cart-utils";

/**
 * Read-only cart unit count for the storefront header.
 *
 * This module has no database or framework imports on purpose: the lookup is
 * injected, so the exact same logic serves the server render, the
 * `getCartItemCount` Server Action and the unit tests. It performs no
 * recalculation, no merge and writes nothing (no cookie is ever issued here).
 */

/** Total UNITS in a stored cart (sum of quantities, not number of rows). Malformed lines are ignored. */
export function countCartUnits(items: unknown): number {
  let total = 0;
  for (const item of parseStoredCartItems(items)) {
    if (Number.isInteger(item.quantity) && item.quantity > 0) total += item.quantity;
  }
  return total;
}

export type CartLookup = { userId: string } | { sessionCartId: string; AND: { userId: null } };

/**
 * Which cart belongs to this request. A signed-in user always uses their own
 * cart (the id comes from the trusted session); a guest only gets a lookup if
 * the cookie looks exactly like an identifier this server issued. No cookie or
 * a forged value means "no cart", which costs no database query.
 */
export function cartLookupFor(userId: string | null | undefined, guestCookie: string | null | undefined): CartLookup | null {
  if (userId) return { userId };
  return isValidSessionCartId(guestCookie) ? { sessionCartId: guestCookie, AND: { userId: null } } : null;
}

export async function readCartCount(
  find: (where: CartLookup) => Promise<{ items: unknown } | null>,
  userId: string | null | undefined,
  guestCookie: string | null | undefined,
): Promise<number> {
  const where = cartLookupFor(userId, guestCookie);
  if (!where) return 0;
  const cart = await find(where);
  return cart ? countCartUnits(cart.items) : 0;
}
