# Nexora design system (Phase 3A foundation)

Source of truth: `app/asset/styles/globals.css`, `app/asset/styles/utilities.css`.
Enforced by `tests/design-tokens.test.ts` (brand palette) and `tests/contrast.test.ts` (contrast + typography wiring).

## Principle
Brand colors (`--primary` #8a2be2, `--secondary` #00bfff, `--accent` #ff8c00, neutrals) are **fills** and are unchanged.
Readable text uses separate **text roles**, so brand fills never change to satisfy contrast.

## Color roles
| Role | Tokens (Tailwind utility) |
|---|---|
| Background / surface / elevated | `--background`, `--surface` (= card), `--surface-elevated` (= popover) , `--surface-2`, `--muted` |
| Text | `--foreground`, `--foreground-secondary` (`text-foreground-secondary`), `--muted-foreground` |
| Brand text (small text on any surface) | `--primary-text`, `--secondary-text`, `--accent-text` (`text-primary-text`, ...) |
| Status fill + on-fill text | `--success/--warning/--info/--destructive` + `*-foreground` |
| Status text (also on 10-15% tints) | `--success-text`, `--warning-text`, `--info-text`, `--destructive-text` |
| Borders / inputs | `--border`, `--input` |
| Focus | `--focus-ring` (`--ring` follows it); global `:focus-visible` outline is 2px |
| Footer (dark in both themes) | `--footer`, `--footer-bottom`, `--footer-foreground`, `--footer-muted`, `--footer-link`, `--footer-link-hover`, `--footer-border`, `--footer-ring` |

Rule: `text-primary` / `text-secondary` / ... (brand fill colors) are for icons and decoration only. Text uses `text-*-text`.

## Typography roles
Families (declared in a non-inline `@theme` so the Arabic override reaches them):
`--font-display` (`font-heading`), `--font-body` (`font-sans`), `--font-technical` (`font-mono`).
Latin roles resolve to `var(--font-fraunces | --font-work-sans | --font-plex-mono, <system stack>)`.
**Available assets today:** only `app/fonts/NotoSansArabic-arabic-variable.woff2` (Arabic). Fraunces, Work Sans and IBM Plex Mono files are **not** in the project, so Latin text uses the system stack.
To add them later: load with `next/font/local` in `app/layout.tsx` with `variable: "--font-fraunces"` (etc.) and add the variable classes to `<html>`. No component changes are required.
Arabic: `html[lang="ar"]` rewrites `--font-body` / `--font-display` to `--font-noto-arabic`.

Role utilities (`utilities.css`): `type-display`, `type-page`, `type-section`, `type-body`, `type-secondary`, `type-caption`, `type-eyebrow`, `type-meta`. Existing pages are not migrated in 3A.
Tracking: `--tracking-eyebrow` / `--tracking-display` are `0` in Arabic, and any `tracking-*` class is neutralised under `html[lang="ar"]` unless the element is `lang="en"`.

## Shape, elevation, motion, size
- Radius: `--radius` scale unchanged (controls `lg`, cards `xl`-`2xl`, panels `3xl`).
- Spacing: Tailwind `--spacing` scale (0.25rem). No second spacing system was added.
- Elevation: `shadow-surface`, `shadow-popover`, `shadow-overlay` (used by dropdown, tooltip, toast, sheet, auth card, header suggestions).
- Motion: `--duration-fast/base/slow`, `ease-standard`, `ease-emphasized`; global reduced-motion rule unchanged.
- Touch: `--touch-target` (2.75rem), applied on coarse pointers to `Button size="lg"` only in 3A.

## Components touched
Button (logical padding, `loading` prop, tokens), Badge (moved to `ui/badge.tsx`, `container.tsx` re-exports it; new `info`, `destructive`, `outline`), Toast (type icon colors, logical hover bridge), image fallbacks (translated), dropdown/sheet/tooltip/toast shadows, Input/Textarea placeholder (full opacity), footer (tokens), header logo (intrinsic aspect ratio).

## Intentionally exempt from contrast tests
Disabled controls, decorative shapes (home category circles, NX tile), region-separating borders, the Sheet scrim, text inside product photography.

## Phase 3B additions
* `Sheet side="start" | "end"`: logical edges and direction-aware slide animation; "left"/"right" remain physical.
* Header: shared `CartLink` with cart count badge, `aria-current` on active navigation, theme menu uses radio items (active choice exposed), language menu stays open on error, `pointer-coarse:size-11` on header icon buttons.
* Footer: semantic footer tokens only, labelled link groups, visible focus ring.

## Phase 3C additions (homepage)
* Layout width is chosen per route group: `app/(root)/layout.tsx` wraps pages in `Container`; `app/(home)/layout.tsx` does not, so the homepage composes full-width bands (`components/home/home-section.tsx`) that center their own content. Both layouts share `components/shared/site-shell.tsx` (Header, `<main id="main-content">`, Footer, cart-count seed).
* New line-height roles `--leading-display` / `--leading-heading` (Arabic raises them via `html[lang="ar"]`); `type-display`, `type-page` and `type-section` use them.
* Directional icons on the homepage mirror in RTL with `rtl:-scale-x-100`.
* Decorative tints on the homepage stay <= 15%, the range covered by the contrast tests. On the inverted CTA band, focus indicators use the band's contrasting colour (`background`) because `--focus-ring` is tuned for ordinary surfaces.

## Phase 3D additions (catalog and product experience)

* **Pagination** (`components/shared/catalog/pagination.tsx`): one component for categories and search. Real links with `rel=prev/next`, `aria-current="page"` on the current number, disabled previous/next are non-focusable `<span aria-disabled>` (never dead links), chevrons mirror with `rtl:rotate-180`, numerals/labels are locale-aware, unrelated query params are kept and page 1 omits `?page`. Below `sm` only "Page X of Y" is shown between the arrows.
* **Product card**: one product link (the title) stretched over the card with `::after`; the image is decorative (`alt=""`). The category link is a different destination and sits at `z-10`. Images stay `object-contain` inside a padded, tinted 4:5 frame so merchant photos of any aspect ratio are never cropped. A sale badge ("20% off" / "خصم ٢٠٪") appears only when a stored compare-at price exceeds the price charged.
* **Gallery**: `object-contain` (not `cover`) so product photos are not cropped; thumbnails use roving tabindex and focus follows selection.
* **Low stock**: `LOW_STOCK_THRESHOLD` (= 5) lives in `lib/constants/index.ts`.

## Phase 3D decisions

* **Merchant content is not translated.** Product, category and variant text is stored in one language (no schema change was made). Merchant strings get `dir="auto"` so Arabic content inside an English UI (and the reverse) lays out correctly; stored text is untouched. Localised merchant content remains a future, separately approved scope (translation tables + admin forms + locale-aware cache keys).
* **Sorting**: `newest`, `price-low`, `price-high`. The rating sort was removed (there is no reviews feature, so no real data); `?sort=rating` redirects to the canonical URL. Price sort uses the price the storefront presents (cheapest purchasable variant; lowest active price if everything is sold out), ranked in code with a `createdAt desc, id asc` tie-break because Postgres cannot order by a filtered relation minimum. Only id/date/variant price+stock of matching products are read for ranking; only one page of full rows is loaded. Revisit if a catalog grows past a few thousand products (a materialised effective-price column would then be the next step, which needs a schema change).
* **Pagination URLs**: page 1 is canonical (`/categories/x`, `/search`). Malformed (`abc`, `0`, `-1`, `01`, `1`) pages redirect to the canonical URL; pages beyond the last redirect to the last page. `MAX_CATALOG_PAGE` (1000) bounds offsets.
* **`/search` indexing**: only the unfiltered catalog (any page) is indexable and self-canonical. Any query, category filter or non-default sort is `noindex, follow` with no canonical, to avoid an unbounded set of near-duplicate URLs. Category pages are self-canonical per page (`?page=N`).
* **Search state**: lives in `lib/catalog-search-controller.ts` (framework-agnostic, unit-tested). The component adopts each new server snapshot, so a header search submitted while already on `/search` replaces input, results and URL together; only the newest request may write results.
* **Product page**: price and availability are shown once, in the live selected-variant panel inside `AddToCart` (the earlier static header copy and the "available options" list duplicated them and could disagree with the selected variant). The short description is shown only when it differs from the full description.
