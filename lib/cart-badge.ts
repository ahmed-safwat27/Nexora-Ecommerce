/** Client-safe cart badge rules (no imports: used by the header and by the server count). */

/** The badge shows this many units, then "99+". */
export const CART_BADGE_MAX = 99;

export type CartBadge = { visible: boolean; overflow: boolean; value: number };

/** Presentation rule: hidden when empty, capped at 99 with an overflow flag. */
export function cartBadge(count: number): CartBadge {
  const safe = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  return { visible: safe > 0, overflow: safe > CART_BADGE_MAX, value: Math.min(safe, CART_BADGE_MAX) };
}

/** Sum of line quantities from a cart snapshot returned by a cart action (units, not rows). */
export function sumLineQuantities(lines: ReadonlyArray<{ quantity: number }> | null | undefined): number {
  let total = 0;
  for (const line of lines ?? []) if (Number.isInteger(line.quantity) && line.quantity > 0) total += line.quantity;
  return total;
}
