import Header from "@/components/shared/header";
import Footer from "@/components/footer";
import { CartCountProvider } from "@/components/shared/cart-count-provider";
import { getCartItemCount } from "@/lib/actions/cart.actions";

/**
 * The shared storefront shell: cart-count seed, sticky Header, <main> landmark
 * and dark Footer. It deliberately does NOT constrain the width of `children`.
 *
 * Each route-group layout decides how its pages are laid out:
 *  - `app/(root)/layout.tsx` wraps children in the centered, padded `Container`
 *    (catalog, product, cart, account, admin, ...).
 *  - `app/(home)/layout.tsx` passes children straight through so the homepage can
 *    mix full-width bands with centered content containers.
 */
export default async function SiteShell({ children }: Readonly<{ children: React.ReactNode }>) {
  // Read-only, one indexed query at most (none for a guest without a cart cookie).
  const cartCount = await getCartItemCount();
  return (
    <CartCountProvider initialCount={cartCount}>
      <div className="flex min-h-screen flex-col">
        <Header />
        <main id="main-content" className="flex-1">
          {children}
        </main>
        <Footer />
      </div>
    </CartCountProvider>
  );
}
