# Phase 3E audit and implementation record

Source-level only. **No browser testing was done**; everything marked "Phase 9" needs real rendering.

## 0. Carry-over: pagination redirects were HTTP 200 + `<meta>` refresh

**Reproduced** on a production build of the Phase 3D checkpoint with `curl` (no redirect following):
`/categories/x?page=1|abc|0`, `/search?page=1|abc`, `/search?sort=rating`, `/search?q=shirt&page=1`,
`/categories/x?page=9` and `/search?page=99` all returned **200** with a `<meta ... refresh>` and no `Location`.
`/categories/<unknown>` returned **200 + noindex** (a soft 404).

**Cause.** Without Cache Components, rendering a `loading.js`/`<Suspense>` fallback starts streaming and fixes the
status at 200 (see `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/loading.md` and
`.../04-functions/redirect.md`). The routes sat under four fallbacks: `app/loading.tsx`, `app/(root)/loading.tsx` and the
two segment `loading.tsx` files, so `redirect()`/`notFound()` in the page always ran after streaming had begun.

**Fix (two layers, no middleware DB access, streaming kept):**
1. `proxy.ts` -> `getCanonicalListingRedirect()` (pure, in `lib/catalog-utils.ts`, reuses `normalizePage`,
   `parseCatalogQuery`, `getCanonicalCatalogRedirect`, `buildPageHref`). Syntactic canonicalisation (`?page=1`, `abc`, `0`,
   `-3`, `01`, empty, retired `sort=rating|newest`) returns a real **308** with `Location`, security headers kept,
   GET/HEAD only. It is idempotent (tested), so it cannot loop.
2. Data-dependent out-of-range pages need the product count, so the page decides them. Catalog routes moved to a new
   `app/(catalog)` route group (URLs unchanged) with a layout identical to `(root)` and **no `loading.tsx`**;
   `app/loading.tsx` moved to `app/auth/loading.tsx`. Each page now: `await categoryFor` (404) -> canonical redirect
   (kept as defence) -> `countCatalogProducts()` (one indexed `count`, same `where` as `getCatalogProducts` via the shared
   `buildCatalogWhere`) -> `redirect()` if out of range -> **then** `<Suspense>` around the product query. Result: real
   **307**, and the skeleton + results still stream.
   Side effect: unknown category slugs now return a real **404**.

Metadata policy unchanged (verified): `/search` index+self-canonical; any q/category/sort/page variant `noindex, follow`
with no canonical; category pages self-canonical. Server-side pagination and deterministic ordering untouched
(`catalog-order-db` integration test passes).

Known trade-offs / notes
- `/categories/x?page=99999`: 308 to `?page=1000` (existing `normalizePage` cap), then 307 to the real last page: two hops.
- `(root)` and `(catalog)` are different layout segments, so navigating between them remounts the shared shell (same as the
  existing `(home)` vs `(root)` split). Header state resets on that navigation. Phase 9: check for flicker.
- `/product/[slug]` still sits under `(root)/loading.tsx`, so an unknown product slug is still a streamed soft 404.
  Out of Phase 3E scope; recorded for later.
- `app/auth/*` keeps a fallback through `app/auth/loading.tsx` (now inside the auth layout, so no nested `<main>`).

## 1. Responsive (3E.1), confirmed from source
- Catalog filter row: `md:grid-cols-[1fr_12rem_13rem_auto]` left the text input ~140px wide at 768px
  (720 inner - 64 card padding - 400 selects - Apply - gaps). Now 2 columns at `md` (search spans both), 4 at `lg`.
- Header at `lg`-`xl` shows the full toolbar and the hamburger. The toolbar `UserButton` is now `compact` (hides the account
  name and "Register" below `xl`); the drawer still renders the full form. Toolbar `shrink-0`, search `min-w-0`.
- Narrow phones: fixed 171px logo + 44px coarse targets cannot fit at <=360px (more with the admin bell). The logo now
  keeps its aspect ratio, can shrink (`w-34 max-w-full`, `sm:` full size) and gaps tighten below `sm`.
- Already fine, unchanged: pagination, gallery, variant tiles, quantity control, footer, mobile sheet (logical props, 44px
  coarse targets, `side="end"`).

## 2. Touch and interaction (3E.2)
- `Button` default/sm/icon/icon-sm/icon-lg, `Input`, `Select` grow to `--touch-target` (44px) on `pointer-coarse` only. This is a
  shared primitive, so admin buttons also grow on touch devices (fine pointers unchanged).
- Product card category link: larger hit area (`py` + negative `my`) without layout shift.
- Header search: suggestion rows >= 44px; popup closes on Tab-away and on pointer (touch/pen) outside taps.
- Add-to-cart uses the shared `Button` loading state (spinner, `aria-busy`, blocks activation).
- Not changed on purpose: quantity +/- remain tab stops next to the spinbutton (APG allows either; removing them would hurt
  some AT users). Variant radios, spinbutton keyboard handling and gallery roving tabindex were already correct.

## 3. Accessibility (3E.3)
- Header search combobox: `aria-expanded`/`aria-controls`/`aria-activedescendant` now derive from the same `expanded`
  value as the rendered listbox (previously could claim expanded with no listbox); "view all results" is a real option (a
  button inside `role=listbox` was invalid); result count is announced via a polite status using the existing
  `productsFound` plural key; keyboard model extracted to `lib/combobox-keys.ts` and unit-tested.
- Skip link target was missing on auth pages (`<main>` had no `id="main-content"`): fixed.
- Loading containers used `aria-label` on role-less `div`s (ignored by AT): replaced by `role="status"` text; skeleton
  blocks `aria-hidden`.
- Category page had `h1 -> h3` (cards): added sr-only `h2` (`productsHeading`, en+ar).
- Account link: accessible name now contains the visible name (WCAG 2.5.3). Decorative icons `aria-hidden`.
- Error toasts: `priority: "high"` (assertive). Toast viewport is already a polite live region; the cart count already has
  its own `role=status` (Phase 3B) so no extra Add-to-Cart announcement was added (it would duplicate).
- Contrast tokens/tests untouched. Reduced motion already global.

## 4. RTL/LTR (3E.4)
- Scan of the whole storefront found **no** physical-direction utilities; directional icons already mirror (with their hover
  nudge). Added a test that fails on any future `ml-/mr-/pl-/pr-/left-/right-/text-left|right/border-l|r/rounded-l|r`.
- Real gap fixed: SKUs and emails were interpolated into RTL text (a hyphenated SKU can display as `123-ABC`). SKUs now render
  in `<bdi dir="ltr">` (add-to-cart, cart, checkout, order); the profile email uses `isolateLtr()`; account name uses
  `<bdi dir="auto">`. `dir="auto"` on merchant names kept. No schema/content translation changes.

## 5. Shared consistency (3E.5)
Design tokens, typography roles, pricing/sale presentation, cart-count behaviour and Phase 3A contrast rules were reviewed
and left unchanged. Phase 3C's `(root)/layout.tsx` source guard is intentionally preserved verbatim; `(catalog)/layout.tsx`
duplicates it and a test keeps them identical.

## Phase 9 visual QA items (not verified)
1. Header at 1024, 1100, 1279px: signed-out, signed-in, admin (with bell); LTR and RTL.
2. Header at 320, 360, 375px: logo shrink legibility, cart badge position, admin bell, no horizontal scroll.
3. Shell remount/flicker when navigating between `(home)`, `(root)` and `(catalog)` routes.
4. Search page filter card at 768-1023px (2-column layout) and 1024+ (4-column).
5. Suggestion popup positioning and focus ring in RTL; screen-reader pass for the combobox, status and cart count.
6. Product card category link hit area on a real touch device.
7. Skeleton -> content layout shift on category/search streaming.
8. Coarse-pointer button sizes on admin tables (shared primitive change).
9. Screen-reader check of `bdi` SKU/email rendering in Arabic.
