"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { sumLineQuantities } from "@/lib/cart-badge";

/**
 * Client copy of the cart UNIT count shown in the header (state only; the
 * server-read and the /order refresh live in cart-count-provider.tsx).
 *
 * The root layout reads the count on the server and passes it as
 * `initialCount`, so the first client render equals the server HTML (no
 * hydration mismatch) and nothing is read from browser storage. Afterwards:
 *   - cart mutations publish the cart their action returned (`syncFromCart`);
 *   - a server re-render with a different `initialCount` (router.refresh,
 *     sign-in, sign-out) replaces the client value.
 */
export type CartCountContextValue = {
  count: number;
  setCount: (count: number) => void;
  syncFromCart: (cart: { items: ReadonlyArray<{ quantity: number }> } | null | undefined) => void;
};

const CartCountContext = createContext<CartCountContextValue | null>(null);

export function CartCountContextProvider({ initialCount, children }: { initialCount: number; children: ReactNode }) {
  const [count, setCount] = useState(initialCount);
  const [seenInitial, setSeenInitial] = useState(initialCount);
  // The server rendered a different count: adopt it during render.
  if (initialCount !== seenInitial) {
    setSeenInitial(initialCount);
    setCount(initialCount);
  }

  const syncFromCart = useCallback<CartCountContextValue["syncFromCart"]>((cart) => {
    if (cart) setCount(sumLineQuantities(cart.items));
  }, []);

  const value = useMemo(() => ({ count, setCount, syncFromCart }), [count, syncFromCart]);
  return <CartCountContext.Provider value={value}>{children}</CartCountContext.Provider>;
}

const FALLBACK: CartCountContextValue = { count: 0, setCount: () => {}, syncFromCart: () => {} };

/** Outside the provider the count is 0 and updates are no-ops. */
export function useCartCount(): CartCountContextValue {
  return useContext(CartCountContext) ?? FALLBACK;
}
