# Phase 3B - Header, Footer, Navigation & Cart Count (checkpoint)

Built on `Nexora_PHASE3A_checkpoint.zip`. Phase 3C not started.

## Cart count
* `lib/cart-count.ts` (pure, injected lookup) + `lib/cart-badge.ts` (client-safe rules) + `getCartItemCount()` in `lib/actions/cart.actions.ts`.
* Source of truth: the existing server cart (`Cart.items`), for guests (httpOnly `sessionCartId` cookie, validated with `isValidSessionCartId`) and signed-in users (session user id). Count = sum of quantities.
* Read-only: one `findUnique` selecting only `items`; no reconciliation, no guest merge, no cookie issued or changed; no query for a guest without a valid cookie. Framework signals are re-thrown (`unstable_rethrow`); other failures show no badge.
* The root layout reads it once per render and seeds `CartCountProvider`; cart mutations publish the cart their action returned (`add-to-cart.tsx`, `cart/page.tsx`); `router.refresh()`/sign-in/sign-out re-render the layout; entering `/order/*` re-reads once (checkout empties the cart server-side).
* Badge: hidden at 0, `99+` above 99, `dir="ltr"` isolate, logical `-end-0.5` offset, aria-hidden; the link's accessible name uses CLDR plurals with the real number; a polite live region announces changes.
* No pricing, discount, tax, shipping, checkout, payment, order or cart-merge code was changed.

## Sheet
New logical `side="start" | "end"` (edges, border and slide offsets flip with `dir`). Physical `left/right/top/bottom` and the default are unchanged. Header drawer uses `side="end"`; the checkout location picker still uses `bottom`.

## Known limits
* The count reflects the stored cart; stock/price reconciliation still happens when the cart page loads.
* A signed-in browser that still carries an un-merged guest cookie shows the account cart until the existing retry merge runs (cart page / next cart action).
* No browser verification of layout, badge placement, drawer animation or touch sizing (Phase 9). DB-backed integration tests could not run (no PostgreSQL).
