"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { getCartItemCount } from "@/lib/actions/cart.actions";
import { CartCountContextProvider, useCartCount } from "@/components/shared/cart-count-context";

/**
 * Checkout empties the cart on the server and then navigates to /order/*, which
 * does not re-render the layout. Re-read the count once when entering that
 * route (one read-only action). Every other route keeps the client count, which
 * cart mutations already keep current.
 */
function OrderRouteCountRefresh() {
  const { setCount } = useCartCount();
  const pathname = usePathname();
  const previousPath = useRef(pathname);
  useEffect(() => {
    const previous = previousPath.current;
    previousPath.current = pathname;
    if (previous === pathname || !pathname.startsWith("/order/")) return;
    let cancelled = false;
    getCartItemCount().then((next) => { if (!cancelled) setCount(next); }, () => {});
    return () => { cancelled = true; };
  }, [pathname, setCount]);
  return null;
}

export function CartCountProvider({ initialCount, children }: { initialCount: number; children: ReactNode }) {
  return (
    <CartCountContextProvider initialCount={initialCount}>
      <OrderRouteCountRefresh />
      {children}
    </CartCountContextProvider>
  );
}
