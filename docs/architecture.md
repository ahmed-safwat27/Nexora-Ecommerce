# Nexora architecture and phased delivery plan

## Current implementation

Nexora is currently a **Next.js modular monolith**, not a split Next.js/NestJS
system. The App Router owns rendering and request-time composition, Auth.js owns
sessions, Server Actions own authenticated mutations, Prisma owns PostgreSQL
access, and Zod schemas define the untrusted-input boundary.

The working modules are:

- storefront catalog, search, product details, and guest/authenticated cart;
- credentials authentication, profile, and delivery address;
- transactional cash-on-delivery checkout and historical order snapshots;
- customer order history;
- role-protected product and order administration;
- Prisma migrations, validated environment configuration, metadata routes,
  security headers, and unit tests for pure business rules.

## Current gaps against the master specification

| Area | Current state | Target direction |
| --- | --- | --- |
| Design system | shadcn semantic tokens with a generic neutral palette | dark-first Nexora brand tokens and shared controls |
| API boundary | Server Components and Server Actions call a server-only data layer | keep boundaries explicit; introduce REST/NestJS only when an independent backend is operationally required |
| Product domain | product images array and aggregate stock | normalized categories, variants/SKUs, and variant inventory |
| Checkout | authoritative COD checkout | explicit delivery and payment domains; verified provider webhooks when a provider is selected |
| Orders | snapshot JSON items and separate paid/delivered flags | normalized payment state and richer fulfilment history |
| Customer features | profile, order history and in-app notifications (Phase 7) | wishlist, verified reviews, and password management |
| Administration | dashboard, products, and order fulfilment | categories, customers, reviews, coupons, inventory ledger, and settings |
| Testing | unit tests plus build/runtime smoke checks | disposable-PostgreSQL integration tests and browser E2E for critical journeys |

## Phase 1 decisions

1. **Do not introduce NestJS yet.** There is no existing NestJS workspace or
   independent deployment requirement. Adding a second application now would
   duplicate auth, validation, and domain behavior while destabilizing working
   flows. Server-only modules remain the backend boundary in this phase.
2. **Do not add state or animation libraries without a concrete need.** Local
   React state and server-rendered data already match the current interactions.
3. **Stabilize shared UI and tokens before redesigning pages.** Brand colors,
   surfaces, focus states, and form controls must be consistent before more
   distinctive composition or motion is added.
4. **Keep PostgreSQL and Prisma authoritative.** Prices, stock, roles, totals,
   and order state are revalidated on the server; client state is never trusted.
5. **Preserve migrations and working routes.** Domain normalization will use
   forward-only migrations and compatibility steps rather than destructive
   rewrites.

## Delivery sequence

1. Foundation: design tokens, UI primitives, environment, error boundaries,
   module boundaries, quality gates, and architecture documentation.
2. Catalog domain: categories, images, variants/SKUs, and inventory semantics.
3. Brand experience: distinctive homepage, collections, richer product detail,
   wishlist, and accessible purposeful motion.
4. Commerce: coupons, delivery choices, payment abstraction/webhooks, and
   fulfilment history.
5. Operations: customers, reviews, inventory ledger, settings, and meaningful
   analytics.
6. Release proof: PostgreSQL integration tests, critical browser E2E journeys,
   accessibility audit, performance budgets, and staging deployment checks.

Each phase must preserve the full `test → lint → typecheck → prisma validate →
build` gate and add verification for its own business invariants.

## Roadmap and Nexora Intelligence (AI-0)

The remaining Commerce Core sequence (4E onward) and the independent Nexora Intelligence (AI) track are ordered in
[`docs/roadmap.md`](roadmap.md). The AI architecture, domain boundaries, tool and security model and decisions are in
[`docs/nexora-intelligence.md`](nexora-intelligence.md); the data-readiness matrix and metric definitions are in
[`docs/nexora-intelligence-data-readiness.md`](nexora-intelligence-data-readiness.md). AI-0 is documentation only:
nothing in the working modules above changes, and AI implementation (AI-1 onward) starts only after Commerce Phase 9.
*Amendment 2026-12-05:* the owner approved parallel development, so AI-1 onward may be *developed* now on Track B
(`docs/track-b-parallel-execution.md`); the Phase 9 requirement now governs *production release*. AI-1 adds the server-only
module `lib/intelligence`, three additive tables (`AiConversation`, `AiMessage`, `AiUsageRecord`), `/api/ai/*` routes and two
feature-flagged pages; none of the modules above was changed (`docs/nexora-intelligence.md` section 13).

Numbering note: the "Phase 5/6/7" headings below record work done under an earlier numbering. In planning documents "Phase N"
means the sequence in `docs/roadmap.md` section 2, which explains the overlap.

## Phase 2 catalog architecture

- `Category` is the canonical classification record. Slugs are unique, active
  categories are customer-visible, and archiving a category also archives its
  products so the required relation never leaves orphaned products.
- `Product` owns editorial content, lifecycle (`DRAFT`, `ACTIVE`, `ARCHIVED`),
  category, base/display pricing, and ordered `ProductImage` records. Public
  queries always require an active product with at least one active variant.
- `ProductVariant` is the only inventory owner. Every product, including a
  simple product, has at least one variant; SKU is normalized to uppercase and
  globally unique. Exactly one variant is the default display/sellable option.
- Variant prices and stock are re-read on every cart mutation and checkout.
  Checkout decrements stock with an atomic `stock >= quantity` predicate inside
  the order transaction, preventing a concurrent request from overselling.
- Cart JSON identifies both `productId` and the exact `variantId`, and keeps SKU
  and variant name for user context. Order JSON stores the same identifiers plus
  the authoritative name, SKU, image, and price snapshot, so catalog edits do
  not rewrite purchase history.
- Catalog mutations are Server Actions that repeat database-backed ADMIN role
  authorization, validate untrusted `FormData` with Zod, translate expected
  uniqueness failures into safe messages, and revalidate affected routes.
- The forward migration converts legacy categories, ordered image arrays,
  product stock, carts, and order snapshots into the normalized catalog without
  rewriting earlier migrations.

## Phase 3 customer experience

- Customer routes remain Server Components by default. Catalog queries, page
  hierarchy, metadata, breadcrumbs, cards, availability, and price presentation
  render on the server; only the gallery, variant/quantity selector, menus, and
  cart mutations cross the client boundary.
- `/search` is the single all-products discovery route and keeps search,
  category, sort, and pagination state in the URL. `/categories` and
  `/categories/[slug]` provide editorial category discovery without duplicating
  the catalog query model.
- Product presentation derives availability bands and starting prices from
  active variants. It never advertises a sold-out variant as the starting price,
  while all authoritative price and stock decisions remain server-side.
- Product galleries use fixed aspect ratios, responsive Next.js images, and
  keyboard-operable tabs. Variant controls use native radios, visible selected
  and unavailable states, quantity buttons, live feedback, and touch-sized
  targets.
- Loading skeletons preserve page structure, empty/error/not-found states offer
  truthful recovery paths, and the global reduced-motion rule applies to every
  CSS transition and skeleton without introducing an animation dependency.
- Dark and light themes share semantic tokens; customer components avoid
  one-off colors and preserve visible focus, semantic navigation, a skip link,
  heading hierarchy, and responsive layouts from narrow mobile grids upward.

## Phase 4 commerce architecture

The cart remains mutable JSON keyed by exact variant, but checkout builds one
trusted summary by reloading the customer-owned cart and catalog records. Money
is converted to integer cents for arithmetic and rounded half-up once per
calculation; persisted order and payment snapshots use PostgreSQL decimal
columns. Currency is explicitly `EGP`. Standard shipping costs EGP 75 and is
free from EGP 1,500 after discounts. Tax is deliberately zero until Nexora
has a jurisdiction rule rather than pretending to provide a tax engine.

Coupons support fixed and percentage values, activation windows, minimum spend,
and usage limits. Codes are normalized and revalidated during checkout. Their
usage counter is conditionally claimed in the same serializable transaction as
inventory, normalized order items, the payment record, and cart clearing.
Variant stock is decremented with a database `stock >= quantity` predicate, so
a concurrent loser rolls back without a partial order or lost cart.

Orders are immutable financial and customer snapshots with a public order
number. `OrderItem` preserves product, variant, SKU, image, unit price,
quantity, and line total. `Payment` is a separate auditable state record, while
`PaymentEvent` provides a unique provider-event boundary for verified,
idempotent webhooks. Checkout idempotency is enforced by the unique customer
and checkout-key pair; duplicate submissions resolve to the original order.

The payment interface lives under `lib/payments`. COD performs no external call
or fake collection. Paymob is exposed only when its conditionally validated
server credentials are configured; it persists local intent, calls hosted
checkout outside a database transaction, verifies callbacks, and passes only
authenticated events into the idempotent processor.

| Scenario | Order | Payment |
| --- | --- | --- |
| COD created | `CONFIRMED` | `PENDING` |
| COD delivered, not collected | `DELIVERED` | `PENDING` |
| COD explicitly collected | `DELIVERED` | `PAID` |
| Paymob initiated | `PENDING` | `PENDING` |
| Verified Paymob success | `CONFIRMED` | `PAID` |
| Verified Paymob failure | `PENDING` | `FAILED` |
| Safe cancellation | `CANCELLED` | `CANCELLED` when not collected |

Order transitions are directional (`PENDING → CONFIRMED → PROCESSING →
SHIPPED → DELIVERED`) with safe cancellation before shipment. Payment status
is never inferred from order status. Admin mutations repeat authorization and
reject invalid transitions; cancelling an uncollected, unshipped order restores
inventory in the transaction.

## Phase 5 operations and Egypt payments

The admin surface is still part of the modular monolith. Its layout and every
mutation repeat database-backed `ADMIN` authorization. Products use server-side
search, filters, sorting, and pagination; variants remain distinct SKU rows.
Inventory changes are deltas rather than client-provided overwrites. A
serializable compare-and-update stores actor, before/after stock, delta, reason,
note, and time in `InventoryTransaction`; consequential order, payment, coupon,
inventory, and product operations also write lightweight `AdminAuditEvent`
records.

Dashboard values are operational aggregates over a selected 1, 7, 30, or
90-day range. Gross order value excludes cancelled orders. Collected revenue is
the sum of `PAID` payment attempts, pending COD is reported separately, and AOV
is gross order value divided by non-cancelled order count. Top products and
categories rank historical `OrderItem` snapshots by units sold. No page-view,
growth-rate, or conversion data is invented.

Nexora's active market currency is EGP and tax remains explicitly zero until a
business tax policy exists. COD creates a confirmed order with pending payment;
delivery and collection are separate admin operations, and only the explicit
collection action moves a delivered COD payment to `PAID`.

Paymob uses the provider-neutral boundary and the Payment Intention endpoint,
with an EGP amount sourced only from the persisted order snapshot. Nexora sends
customer/item snapshots and the public order number, stores the provider order
reference and hosted checkout URL, and permits multiple idempotent attempts on
one pending order. External provider calls occur after the local order,
inventory reservation, and payment attempt are committed, never inside the
database transaction. Failed intention creation leaves a retryable order rather
than creating another order.

```text
Customer
   ↓
Checkout
   ├── COD → CONFIRMED order → PENDING payment → delivered → explicit collection
   └── Paymob → PENDING order/payment
                    ↓
              Payment Intention
                    ↓
              Hosted Checkout
                    ↓
              Paymob Callback
                    ↓
          SHA-512 HMAC verification
                    ↓
           unique PaymentEvent
                    ↓
             PAID / FAILED
                    ↓
             Order state update
```

The public webhook is the sole unauthenticated payment route. It verifies the
complete processed-transaction canonical field sequence with SHA-512 HMAC and
a timing-safe comparison before correlation or persistence. A unique provider
event ID makes callback retries harmless. Browser redirects only load the
server-stored order/payment state and cannot mark payments successful. Paymob
refunds are deliberately unsupported until merchant capability and the current
refund contract are proven.

### Commerce Phase 5: Paymob completion

The full contract, official sources (read 2026-12-05), state rules, the list of authenticated events that are deliberately
not applied, and the manual sandbox checklist are in `docs/paymob.md`. The implemented behavior, in brief:

- The webhook authenticates before any database access (JSON type, a body limit enforced while streaming, schema, constant-time
  HMAC), answers 400 for a rejected callback and a retryable 500 for a Nexora-side storage failure, and acknowledges (200,
  applied to nothing) non-transaction callbacks and refund/void/capture child transactions.
- The event processor applies a `PAID` or `AUTHORIZED` event only when the callback's amount and currency equal the persisted
  payment. An authenticated collection that cannot be applied is logged as `commerce.payment.reconciliation_required`
  (identifiers only) and, for `PAID`, left on record as a `PaymentEvent`; it never changes an order or rewrites `paidAt`.
- The provider requires Paymob's `intention_order_id` (the id callbacks carry as `order.id`), bounds the outbound call to 10 s,
  and maps uncaptured authorizations to `AUTHORIZED`. (Phase 5 also classified refunds from the callback's refunded amount;
  Phase 5.1 removed that, see below.)
- The return page resolves the customer's own order from Paymob's `order` id (or an `NX-…` reference) and is read-only; the order
  page shows the persisted state, a pending-confirmation notice and a Continue/Retry control.
- No schema change and no migration. Refund execution remains unsupported.

### Commerce Phase 5.1: callback integrity

Paymob's HMAC protects 20 listed fields and nothing else, so anything outside them can be changed by whoever delivers a request.
Three consequences of that were corrected (full detail and the field-trust table are in `docs/paymob.md`):

- **Refunds are reported, never classified.** `refunded_amount_cents` is unsigned and is never read. A signed `is_refunded` becomes a
  provider event `REFUND_REPORTED`: the payment keeps its last verified status, the report is stored once as a `PaymentEvent`, and
  an error-level `commerce.payment.reconciliation_required` (reason `refund_reported`) asks a person to reconcile. `REFUNDED` and
  `PARTIALLY_REFUNDED` can come only from an adapter that independently trusts the amount; the Paymob adapter does not.
- **Correlation is by the signed Paymob `order.id` only.** The unsigned `merchant_order_id` fallback was removed from both the
  provider and the event processor; an authenticated callback that matches no stored payment is reported (`unknown_payment`).
- **The signed `integration_id` must equal the configured one**, checked after the HMAC. A mismatch (and any authenticated
  refund/void/capture child transaction) is acknowledged with 200, applied to nothing, and reported at error level.

Also: a return with no reference now goes to the order list instead of showing the latest online order, and a cancelled payment on a
pending order shows an explanation with no Retry. The Phase 4F retry action gained one lookup clause so the refusal holds for a
hand-crafted request too (the SHA-256 pin is kept: the guard hashes the function without that clause). No schema change, no migration,
no dependency change.

## Phase 6 release hardening

Nexora V1 retains the modular monolith. Production responses use a per-request
nonce Content Security Policy, anti-framing/MIME/referrer/permissions headers,
and HSTS on production HTTPS. Request-scoped rendering lets Next.js attach the
nonce to framework scripts without an `unsafe-inline` script exception. The
Paymob callback requires JSON, enforces a 256 KiB limit, validates the processed
transaction shape, verifies the full SHA-512 HMAC, and only then enters the
unique `PaymentEvent` transaction boundary.

A final forward migration adds database checks for non-negative money,
financial-total consistency, positive order quantities, coupon bounds, currency
format, and inventory-ledger arithmetic. They are `NOT VALID` so historical
financial records are never silently rewritten: PostgreSQL enforces them for
new or changed rows while operators separately reconcile and validate legacy
rows in a reviewed maintenance window.

Node.js 22 LTS is the deployment baseline. Production requires a public HTTPS
canonical URL and Auth.js secret; COD-only environments do not require Paymob
secrets. Active EGP analytics exclude cancelled orders from gross order value,
count only `PAID` payment records as collected revenue, and report pending COD
separately. `docs/release-checklist.md` defines the PostgreSQL, browser,
accessibility, and Paymob sandbox evidence required in the target environment.

Prisma Client output is reproducibly generated by `postinstall` and is not
tracked in Git. This keeps generated implementation artifacts out of reviews
and ensures `npx prisma generate` can be run as a clean release gate. Server
failure logs intentionally omit arbitrary error messages and stacks; only safe
operation identifiers, error classes, and short machine codes are recorded.

The final catalog audit also makes visibility relationally complete: public
queries require an active category, at least one image, and an active variant.
`Product.price` is an explicit denormalized sort key synchronized to the lowest
active variant price by admin writes and a forward migration, so price sorting
matches the price customers actually see. Cart refreshes batch variant reads in
one query instead of issuing an N+1 query per line.

### Commerce Phase 6: Admin Core and payment reconciliation

Owner-supplied sequence (see `docs/roadmap.md`). Hardens the existing admin area and adds, without new infrastructure:
`lib/admin/authz.ts` (database role re-read, in-transaction recheck), `lib/admin/audit.ts` (same-transaction audit events),
`lib/admin/financial-metrics.ts` (refund-aware, per-currency dashboard figures), `PaymentReconciliationCase` and
`PaymentRefundRecord` (one additive migration), the reconciliation and payment detail pages, and administrator-recorded refunds
(`lib/payments/recorded-refunds.ts`). It does not call any Paymob refund API. Details: `docs/admin-core.md`,
`docs/payment-reconciliation.md`.

## Phase 7 admin new-order notifications

> **Superseded in detail by the owner-sequence Phase 7 (Notifications).** The text below is the historical baseline design and is
> kept unchanged. The current model, event catalogue, transaction behaviour, audience separation, polling cadence (60 s,
> count endpoint only) and retention are in [`docs/notifications.md`](notifications.md); the unique key is now
> `(userId, dedupeKey)` and the enum has eleven types.

No notification infrastructure existed before this phase; `Notification` is a
new, deliberately minimal model (one row per Admin/Order/type) rather than a
generic activity feed. It is created inside the same `Serializable` order
transaction as the `Order` row itself (`lib/actions/order.actions.ts`), so a
rollback (stock conflict, coupon race, cart-version mismatch) never leaves an
orphaned notification and a committed order never leaves an Admin unnotified.
Every current `ADMIN` user gets their own row, so unread state and mark-read
actions are independent per Admin.

The unique `(userId, orderId, type)` constraint is the idempotency guard.
Callers always write with `createMany({ skipDuplicates: true })` instead of
checking for existence first, so retried checkout requests, retried
serializable transactions, and repeated notification-list polling can never
produce a duplicate row. `type` was an enum with a single member (`NEW_ORDER`), kept as an enum rather than a free string so a future notification kind
extends the model instead of requiring a new one.

Authorization follows the same pattern as every other admin mutation: the
Server Action layer (`lib/actions/notification.actions.ts`) and the polling
route (`app/api/admin/notifications/route.ts`) both re-check the `ADMIN` role
against the database, never the session claim alone. Every read and write is
additionally scoped to the signed-in user's own `id` — `updateMany({ where: {
id, userId } })` for mark-read, `findMany({ where: { userId } })` for the
list — so one Admin can never see or mutate another Admin's notifications;
there is no notification or Admin identifier accepted from the client that
could target someone else's rows.

The Admin Header bell polls the JSON route on a fixed 30s interval (no
WebSockets/SSE — that is explicitly Phase 8 scope), renders nothing for
non-Admin sessions so only Admins ever poll, and reuses the existing Phase 6
`/admin/orders/[id]` route rather than introducing a second order-details
view. Notification text is limited to the order number, currency, and total —
no shipping address, phone number, or payment detail — so the bell cannot
leak customer PII into a shared or screen-shared browser session.

### Layout composition (Phase 3C)
`SiteShell` renders the shared storefront chrome without constraining width. `app/(root)/layout.tsx` adds the centered `Container` for catalog/product/cart/account/admin routes; `app/(home)/layout.tsx` adds nothing, letting the homepage use full-width sections. Route groups do not change URLs, and neither group layout is a root layout (only `app/layout.tsx` is), so navigation between them stays client-side; the shell re-renders on that transition.

## Phase 7 notifications (owner sequence)

A central, typed notification service (`lib/notifications/`) emits customer and administrator in-app notifications from
verified server-side events, inside the business transaction, with a stable per-event identity enforced by
`UNIQUE(userId, dedupeKey)`. Audiences are separate end to end (stored audience, `(userId, audience)` scoping, separate
routes/actions/pages, fresh database role check for administrators). The UI renders from structured parameters in the viewer's
language. Email/SMS/push, queues, WebSockets and a scheduler are not part of this phase. Full design, failure behaviour,
retention and rollback: [`docs/notifications.md`](notifications.md).

## Phase 8 customer support (owner sequence)

A human support system in four layers: customer UI (`/account/support`), administrator operations (`/admin/support`), domain
services (`lib/support/*`, `lib/actions/support.actions.ts`, `app/api/support/**`) and storage (`SupportConversation`,
`SupportMessage`). Messages are append-only with a gapless per-conversation sequence; read state is a pair of cursors; every
write is one transaction on a row-locked conversation that also writes the Phase 7 notification (through
`lib/notifications/events.ts`) and, for administrator actions, the `AdminAuditEvent`. Operations are idempotent per author
(`UNIQUE(senderId, idempotencyKey)` plus a payload hash). There is no AI code, no assignment, no attachment and no external
channel. Full design, lifecycle, limits, migration/rollback and owner decisions: [`docs/customer-support.md`](customer-support.md).

## Phase 9 QA and production readiness (owner sequence)

No feature was added. The phase audited the whole Track A application and changed only what the evidence required. Architecture-relevant outcomes:

- **Status semantics.** A `loading.tsx` is a Suspense boundary that streams a 200 shell; it must therefore never sit on or above a page that calls `notFound()` or
  `redirect()`. `(root)/loading.tsx` and `product/[slug]/loading.tsx` were removed; `tests/http-status-phase9.test.ts` enforces the rule over the source tree.
  Admin keeps its skeletons because the admin layout gate runs outside them.
- **API authentication.** The proxy answers unauthenticated protected `/api/*` with `401 {"error":"UNAUTHENTICATED"}`; pages keep the sign-in redirect.
  Authorization remains in the route/service (the proxy is an additional gate, not the only one).
- **CSP.** `script-src` and `style-src` stay nonce-only. The only inline-style allowance is `style-src-attr` with `'unsafe-hashes'` for the two `next/image` strings.
  `lib/zod.ts` is the single zod entry point (browser `jitless`), and `ThemeProvider` receives the request nonce.
- **Schema/database agreement.** `schema.prisma` now matches the migrations (`@default(now()) @updatedAt`, `@db.JsonB`, the two declared Cart indexes); applied migrations are immutable and checksummed in a test.
- **Operations.** `scripts/ops-health-queries.sql` (read-only), `scripts/phase9-qa/` (evidence harness), and the runbooks in `docs/phase9-operational-readiness.md`.
- **Known architectural limits, deliberately not changed:** per-process rate limiting; O(products) price sorting; sequential-scan admin search; in-transaction in-app notifications (correct until an external channel exists).
  Details and thresholds: `docs/phase9-security-review.md`, `docs/phase9-performance-review.md`, `docs/phase9-owner-decisions.md`.

---

## Amendment 2026-12-15: Customer Intelligence (AI-2)

The Intelligence Core gained a customer layer: `lib/intelligence/customer/` (pure logic and tools: search, similar, budget, policy, references; no database access), `lib/intelligence/services/` (the only database-touching
code: public catalog, owner-scoped orders, page context) and `lib/intelligence/anonymous.ts` + `http-anonymous.ts` (anonymous sessions). Tools receive services by injection. Data flow:
client -> route (delegates only) -> HTTP layer (flags, origin, identity, strict body) -> orchestrator (rate limit, history, quota reservation before every provider call) -> provider -> tool pipeline
(audience, principal re-verification, input validation, bounded execution, output validation) -> service -> database. Schema: two anonymous tables and one column (see `docs/customer-intelligence.md` section 8).

## Track C Competition Preview note (Phase 9 + AI-2.1)

Integration seams (see `tests/integration/track-c-cross-track-db.test.ts`): AI code never imports Phase 8 support conversation code or tables (the single allowed edge is the public support-hours
constant in `lib/support.ts`); `User` keeps all Phase 9 relations plus `aiConversations`; Track A and Track B share the per-process limiter table under separate key prefixes;
the Coming Soon pages (`/account/intelligence`, `/admin/intelligence`) are inert server components with no API behind them.
