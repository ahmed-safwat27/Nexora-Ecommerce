# Phase 9 browser QA (production build, Chromium 159, HTTPS)

Rig: `next start` behind a TLS proxy (`scripts/phase9-qa/serve.sh`), disposable PostgreSQL, synthetic accounts. Chromium from Playwright
(headless). **Not run:** Safari/WebKit, Firefox, real phones, real screen readers.

## 1. Coverage honesty table

| Brief item | Status | What was actually done |
|---|---|---|
| Page loads, all areas, anonymous / customer / admin | **PASS** | 32 pages, 0 CSP violations, 0 page errors (`sweep.mjs`) |
| CSP on homepage, catalog, product, auth, checkout, admin, support | **PASS** | same sweep; also `/account/support/*`, `/admin/support/*` |
| Responsive matrix 320/360/375/768/820/1024/1280/1440, en + ar | **PASS** | 8 widths x 2 locales; 0 horizontal overflow after fixes (§2) |
| Automated accessibility (axe WCAG 2 A/AA, 2.1 A/AA) at 375 and 1280, en + ar | **PASS** after fixes | storefront 8 pages, customer 9, admin 11; negative control proves axe detects violations |
| RTL/LTR document direction | **PASS** | `lang`/`dir` correct on all 56 loads |
| Keyboard operation, visible focus, screen reader announcements | **NOT_TESTED** (partial structural only) | not executed in a browser or with a screen reader; `role="log"` live region and labelled controls verified structurally by axe |
| Touch target sizes, reduced motion | **NOT_TESTED** | the shared `Select`/inputs use `pointer-coarse:h-(--touch-target)` in source; not measured |
| Real devices | **BLOCKED** | none available; matrix in §4 |
| Full journey Home → Category → Search → Product → Variant → Cart → Checkout → Order in the browser | **NOT_TESTED this phase** | covered by existing automated tests only (see below); not driven end to end through the UI |
| Address book at checkout (saved addresses, default preselect, switching, opt-in save, edited-for-this-order notice, two-tab delete) | **NOT_TESTED in browser** | logic covered by `checkout-addresses-db`, `checkout-form-state`, `checkout-form-address`, `address-*` tests (passing); no browser run |
| Invalid phone, over-long notes, focus-first-invalid, idempotency key, double-click | **NOT_TESTED in browser** | server-side behaviour covered by `checkout-addresses-db` (same key twice = one order/payment/stock decrement); UI behaviour not exercised |
| Paymob redirect | **BLOCKED** | no sandbox credentials |
| Google Maps (load, drag, click, geocode, race conditions, mobile) | **BLOCKED** | no API key. No-key fallback renders (checkout loaded with 0 errors). Race conditions are covered only by the existing deterministic **mocked** tests (`maps-*`), which are not real-provider evidence. |
| Large catalog, pagination, sorting at scale | **PASS (limited)** | 20,000 products; see `docs/phase9-performance-review.md` |
| Cart concurrency | **PASS (existing tests)** | `cart-*` integration tests; not re-driven through a browser |

## 2. Defects found by the browser sweep (all fixed, all guarded)

| Defect | Where | Evidence before | Fix |
|---|---|---|---|
| Horizontal overflow on phones | **Checkout** at 320/360/375 px, both locales: `scrollWidth 391` in a 375 px viewport | grid `form.grid.gap-8.lg:grid-cols-3` had an implicit **auto** column; the track resolved to 374.7 px inside a 343 px content box | `grid-cols-1` base (`minmax(0,1fr)`); same latent pattern fixed on the cart |
| Horizontal overflow | Admin reconciliation filters, 320-375 px | same auto-column grid | `grid-cols-1` |
| `<li>` outside any list (axe `listitem`, serious) | support thread, all 4 en/ar x 375/1280 | `<ol role="log">`: a role on the list replaces its list semantics | live region moved to a wrapper `<div role="log">`; real `<ol>` inside |
| 10 `<select>`s without an accessible name (axe `select-name`, **critical**) | admin products (4), orders (4 filters), order card (1), order detail (1), inventory (1) | no label | `aria-label` from translated strings; 7 new dictionary keys, en + ar |
| Scrollable table not keyboard-reachable (axe `scrollable-region-focusable`) | admin customers at 375 px (and 5 other table wrappers that scroll at other widths) | `overflow-x-auto` div not focusable | `tabIndex={0}` on all six |

After fixes: **0 overflow findings and 0 axe violations** on 28 pages x 2 locales (axe at 2 widths, overflow at 8). Guards:
`tests/a11y-responsive-phase9.test.ts` (8 tests: no role on `<ol>/<ul>`, wrapper structure, every admin `Select`/`<select>` labelled, every scrollable admin wrapper focusable,
checkout/cart/reconciliation base columns, dictionary parity).

Caveats: axe finds roughly a third of WCAG issues; passing it is **not** a WCAG conformance claim. Colour contrast was included in the run (no violations) but only in the light theme
(the dark theme was not separately swept). Automated overflow detection ignores content inside intentionally scrollable containers.

## 3. HTTP status behaviour observed in the browser run
See `docs/phase9-security-review.md` §5. Browser consoles show the standard `Failed to load resource: 404` line for the three intentional 404 navigations; that is not an application error.

## 4. Device test matrix (to run on hardware; none run here)
| Device class | Browser | Must check |
|---|---|---|
| iPhone SE/8 (320-375 px) | Safari | checkout form, address select, sticky order summary, keyboard covering fields, RTL |
| iPhone 15 (393 px) | Safari | map picker touch drag, payment redirect and return |
| Android 360 px | Chrome | checkout, notification badge polling, support thread composer |
| iPad (768/820) | Safari | admin tables, product gallery |
| Desktop 1280/1440+ | Chrome, Firefox, Safari | full storefront/admin, keyboard-only pass, NVDA/VoiceOver pass on checkout and support |
Each in Arabic and English, with VoiceOver/TalkBack reading the support thread live region and checkout error summary.
