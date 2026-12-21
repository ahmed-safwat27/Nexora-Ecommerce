# Phase 3C - Homepage Experience & Full-Width Layout (checkpoint)

Built on `Nexora_PHASE3B_checkpoint.zip`. Phase 3D not started.

## Full-width solution
* `components/shared/site-shell.tsx` (new): Header, `<main id="main-content">`, Footer and the cart-count provider, with no width constraint.
* `app/(root)/layout.tsx`: now `SiteShell` + the same `Container` as before, so every existing route renders as it did.
* `app/(home)/layout.tsx` (new): `SiteShell` only. `app/(root)/page.tsx` moved to `app/(home)/page.tsx` (URL unchanged: `/`).
* No pathname checks, no duplicated layout. Trade-off: moving between `/` and other routes remounts the shell (header drawer closes; cart count is re-seeded from the server, as on any layout change).
* `app/(home)/loading.tsx` (new) mirrors the full-width structure; `(root)/loading.tsx` unchanged for other routes.

## Homepage
* `components/home/`: `hero`, `category-showcase`, `brand-story`, `home-cta`, `home-section` (band + `SectionHeader`). All server components; no client JS added.
* Same data calls (`getActiveCategories`, `getFeaturedProducts`, `getLatestProducts`), same hero product choice (`featured[0] ?? latest[0]`), same links, same translation keys. No new translation keys, dependencies, images or copy.
* Hero: editorial two-column layout (logical columns, mirrors in RTL), real product image with `fill`, `priority`, fixed 4:5 frame, `sizes`; existing NX tile when no product exists.
* Categories: typographic tiles (categories have no image field), whole tile is the link, still first four.
* Featured: own header (title + "View all" to `/search`), `ProductList` unchanged. The "N Viewing" counter that `ProductList` shows when given a `title` is no longer rendered for this section.
* Newest: banded section, same data and sort link. Brand story: same message and two points. CTA: same destination, plus a text link to `/categories`.
* Arrows now mirror in RTL (previously pointed the wrong way in Arabic). `type-display`/`type-page`/`type-section` use Arabic-aware line-height tokens.

## Known limits
* Category names/descriptions are single-language database values; there is no localized category data to display.
* No browser verification of layout, spacing, wrapping, hover/focus visuals or RTL composition (Phase 9).
* DB-backed integration tests and a data-backed render of the page could not run (no PostgreSQL). The production build used placeholder env values only.
* `tests/seed-admin.test.ts` fails without `SEED_PASSWORD` (also fails at the 3B baseline); it passes when that variable is set.
