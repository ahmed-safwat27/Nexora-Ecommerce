# Phase 3C.1 - Featured counter preservation fix (checkpoint)

Built on Phase 3C. Phase 3D implementation not started.

## What the "N Viewing" counter was
`ProductList` rendered `{products.length} {t.viewing}` ("4 Viewing" / "4 عرض") in its title header. It is the number of products rendered in that list, derived from the real array. It is not a viewer count, and it appeared only when `ProductList` was given a `title` (the Featured section).

## Fix
`app/(home)/page.tsx`: the Featured header action now shows `{featured.length} {t.viewing}` (same `text-sm text-muted-foreground` presentation) next to the "View all" link. `ProductList`, `ProductCard` and the Phase 3C layout are unchanged (`product-list.tsx` is byte-identical to the Phase 3B file). No new data, keys or dependencies.
The wording ("4 Viewing") reads oddly and is carried over as originally shipped; improving it is a copy decision for a later phase.

## Tests
`tests/homepage-3c.test.ts` gained one test asserting the counter derives from `featured.length`, uses `t.viewing`, contains no random/viewer-count code, and that `ProductList` still has its original counter.

## Added
`docs/phase-3d-audit.md` (audit only).
