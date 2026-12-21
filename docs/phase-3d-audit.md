# Phase 3D audit (read-only; no Phase 3D code written)

Audited against the Phase 3C.1 working copy. Findings from static reading only; nothing here was observed in a browser (Phase 9). Items marked (verify) are inferred from code and need a runtime confirmation.

## Status legend
OK = works and should be preserved. PARTIAL = works, gaps. MISSING = not present.

## Inventory
1. Product card (`product-card.tsx`, `product-list.tsx`) - PARTIAL. OK: server component, equal heights (grid stretch + `mt-auto`), real price/compare-at/"from", availability + New badges, focus-visible states, 4:5 stable frame, sizes. Gaps: (a) three links per card (image, title, category) and the image link's name is "<alt> View product <name>" (duplicated); (b) `AspectRatioImage` defaults `objectFit="contain"` and the card never overrides it, so photos letterbox in the frame while hero/gallery use cover; (c) availability is summed across variants; (d) no sale cue although compare-at data exists; (e) every card hydrates a client image component only for its onError fallback.
2. Catalog grid - OK/PARTIAL. 2/3/4 columns, gap scale consistent, 12 per page (divisible by 2, 3 and 4). `ProductList` title header is used only by callers that pass `title`.
3. Category pages - PARTIAL. `/categories` and `/categories/[slug]` are server-rendered with metadata/canonical. `[slug]` hardcodes `page: 1` and ignores `searchParams`: only the first 12 products are reachable there while the header shows `totalProducts`. MISSING: `?page=N`.
4. Search (`/search`, `catalog-search.tsx`, `/api/search`, header suggestions) - PARTIAL. OK: SSR first render, URL state, debounce, abort of stale requests, live status region, rate-limited API, no-JS GET form, `isFirstRun` guard. Gaps: (a) (verify) `CatalogSearch` seeds `useState` from props and has no `key`, so a header-search submit while already on `/search` re-renders the server page but the client keeps old q/results; (b) results update via `history.replaceState` (no back-button steps); (c) no scroll/focus reset after page change; (d) "Apply" button is redundant with live filtering; (e) curly quotes are hardcoded around the query for both locales; (f) matching is `contains` on English-authored text, so Arabic queries find nothing; (g) `/search` metadata has no canonical.
5. Filters and sorting - PARTIAL. Server-side category + sort (newest, price-low, price-high, rating) with zod whitelist. Gaps: (a) `orderBy` has no unique tiebreaker, so equal `createdAt`/`price` rows can repeat or vanish across pages (seed data shares prices); (b) "rating" sort is offered but ratings are never displayed (`ProductRating` is unused; reviews do not exist); (c) price sort uses the cheapest active variant even if sold out, while the card shows the cheapest purchasable one; (d) no active-filter summary. No new filter types are proposed (new commerce features are out of scope).
6. Pagination - PARTIAL. `/search` has prev/next with real hrefs but click is intercepted; disabled state is `aria-disabled` + `pointer-events-none` (still focusable); no page numbers; arrows not RTL-aware; markup is inline in a client component. Category pages: MISSING (see 3). `getCatalogProducts` clamps an out-of-range page silently (no redirect/404, duplicate-content risk).
7. Product details (`product/[slug]/page.tsx`) - PARTIAL. OK: metadata/OG, breadcrumbs, one h1, labelled sections, related products. Gaps: price + availability appear twice (header and inside `AddToCart`); when `shortDescription` is empty the same text renders twice; `loading.tsx` skeleton does not match the real two-column layout; no structured data; hardcoded `tracking-[0.2em]` eyebrows are neutralised for Arabic by the global rule.
8. Gallery (`product-images.tsx`) - PARTIAL. OK: fixed aspect, `fill`+`sizes`, arrow/Home/End keys (RTL-aware), translated labels. Gaps: arrow keys change selection but focus does not move to the new tab (roving tabindex without focus move); panel has no `aria-labelledby`; a single `imageError` index means a second failing image overwrites the first; fallback SVG duplicated inline instead of the shared fallback.
9. Variants and quantity (`add-to-cart.tsx`) - PARTIAL. OK: native radios, non-colour selected cue (check icon), sold-out variants disabled, quantity clamped to stock, server action re-validates. Gaps: tiles show name + SKU + words only (no per-variant price, no size/colour grouping); quantity wrapper has `aria-label` but no `role="group"`; "Added" state is not reset when quantity changes; the low-stock threshold (5) is duplicated in `product-presentation.ts` and `add-to-cart.tsx`; the file is 2 dense lines per block and hard to maintain.
10. Pricing/availability - OK/PARTIAL. `ProductPrice` is locale-formatted, compare-at only when greater, accessible "previously" label, `from` for varying prices. Currency is a prop defaulting to EGP. Low stock does not state a count (fine; do not invent urgency).
11. Add to cart - OK. Server action, cart-count sync, toast with Review-cart action, error toast, disabled while adding. Out-of-stock-for-all-variants shows a disabled "Add to cart" with no sold-out wording on the button.
12. Arabic/English content - LIMITATION (see below).
13. Responsive structure - PARTIAL (static review only): grids are mobile-first and logical; catalog filter row uses a fixed `md:grid-cols-[1fr_12rem_13rem_auto]`; header search is `lg` only, mobile reaches search through the menu "Shop" link and the catalog page.
14. Accessibility/interaction - see per-item gaps; global focus ring, reduced-motion rule and touch targets from 3A/3B apply.

## Localization investigation (schema unchanged)
* `Product` (name, shortDescription, description, brand, banner), `Category` (name, description) and `ProductVariant` (name, size, color) are single-language strings. There is no translation table or locale column anywhere in `prisma/schema.prisma`.
* Data access: `toCatalogProduct` copies those strings verbatim; `unstable_cache` keys (`featured-products`, `latest-products`, `active-categories`, `product-by-slug`, `related-products`) contain no locale; search `contains` runs on the same strings; admin forms/validators write a single value; the seed is English only.
* Therefore UI chrome is bilingual but merchant content is shown as authored in both locales. This is a data-model limitation, not a rendering bug.
* Options (decision needed; none implemented): A) `ProductTranslation`/`CategoryTranslation` tables with `locale`, with locale-aware reads, cache keys, search and admin forms (schema + admin change); B) nullable `*Ar` columns (smaller, less extensible); C) no schema change. Recommended for 3D: option C now (safe display fixes below) and a separate approved schema phase for A.
* Safe 3D display work under C: `dir="auto"` on merchant strings so Arabic content in an English UI (and the reverse) lays out correctly; keep the variant `size`/`color` values as authored; document the limitation in admin docs.

## Prioritised issues
P1 (correctness / roadmap): category `?page=N`; deterministic sort tiebreaker; out-of-range page handling; stale `CatalogSearch` state after header search (verify).
P2 (a11y/consistency): card link duplication and image fit; gallery focus + error state; quantity group role; pager disabled/RTL/page-numbers; duplicate price/description on detail page; reset "added" state.
P3 (polish): per-variant price/size/colour display; sold-out button label; skeleton parity; `/search` canonical; centralise low-stock threshold; remove unused `ProductRating` or leave; structured data (optional).

## Expected files to modify in Phase 3D
`app/(root)/categories/[slug]/page.tsx`, `lib/catalog-utils.ts` (add `categoryUrl`/page helpers), `lib/actions/product.actions.ts` (read-only: add tiebreaker `{ id: "asc" }` to `orderBy`, optionally `Promise.all` count + find), new `components/shared/catalog/pagination.tsx` (server, real links), `components/shared/catalog/catalog-search.tsx` (use shared pager, `key`/sync fix, focus/scroll on page change), `app/(root)/search/page.tsx` (key by query string, canonical), `components/shared/product/product-card.tsx` and `product-list.tsx` (only for link duplication/image fit; global card change is the stated 3D scope), `components/shared/product/product-images.tsx`, `components/shared/product/add-to-cart.tsx`, `app/(root)/product/[slug]/page.tsx` and its `loading.tsx`, `lib/product-presentation.ts` (threshold constant), `lib/i18n.ts` + `lib/i18n-dictionaries/*` (only if new labels are needed, both locales), `docs/design-system.md`. Not touched: schema, checkout, payment, auth, admin logic, cart actions.

## Implementation sequence
1. Read-path correctness: sort tiebreaker + `categoryUrl` + tests.
2. Shared `Pagination` (server, RTL-aware, `rel=prev/next`, `aria-current`, real disabled state).
3. Category page `?page=N` (clamp -> redirect/404 for out-of-range, self-canonical).
4. Search page: adopt shared pager, fix remount/stale state, focus/scroll reset.
5. Product card (link structure, image fit decision) - single global change.
6. Detail page de-duplication + gallery fixes + add-to-cart a11y/state.
7. `dir="auto"` for merchant content; docs; full verification.

## Acceptance criteria
* `/categories/x?page=2` renders items 13-24 from the server with working prev/next links and no JS; `?page=0`, `abc` -> page 1; beyond last page -> not silently duplicated.
* No product appears twice or is skipped across pages for any sort when prices/timestamps tie.
* Filtering and sorting still run server-side with unchanged query params; `/api/search` contract unchanged.
* Header search while on `/search` shows the new query's results.
* One tab stop per card to the product; accessible names are not duplicated; card height consistent.
* Gallery arrow keys move focus with selection; multiple failed images each show the fallback.
* Quantity control exposes a group name; button state matches selection.
* Prices, badges, stock, links and add-to-cart behaviour unchanged; Arabic/RTL arrows mirror; no physical-direction utilities; contrast tests pass.
* tsc, eslint, full test suite and build pass; no new dependencies; schema diff empty.

## Risks
Category/search pager refactor touches a client component with a subtle first-run guard (regression risk for deep links); changing `orderBy` alters result order for tied rows (intended); global card change affects home, search, category, related lists and the Phase 3C featured/newest sections; removing the duplicate price block must keep the selected-variant price live for assistive tech; `key`-ing `CatalogSearch` resets local state on every URL change (acceptable, but test debounce interplay); any locale work beyond `dir="auto"` requires schema + admin changes and cache-key changes.

## Tests to add/update
`catalog-utils.test.ts` (category URL builder, page coercion, clamp helper); new `pagination.test.ts` (render markup: hrefs, aria-current, disabled, RTL arrows) using string render or source assertions like `shell-3b.test.ts`; new `catalog-order.test.ts` (orderBy includes tiebreaker, via source assertion or a pure builder extracted from the action); `product-presentation.test.ts` (threshold constant); new `product-card.test.ts` (single product link in tab order, no duplicated sr-only name); new `gallery-a11y.test.ts` / `add-to-cart-a11y.test.ts` (source assertions: focus move, role=group); `i18n.test.ts` already guards key parity; `homepage-3c.test.ts` must stay green. DB-backed pagination tests belong in `tests/integration` (need PostgreSQL).
