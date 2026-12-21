# Nexora release readiness

Quick reference for building and deploying Nexora. See
`docs/release-checklist.md` for the full external QA/verification matrix
and `docs/architecture.md` for the phased delivery history.

## Project

Nexora is a Next.js (App Router) modular monolith: Server Components and
Server Actions call a server-only data layer directly, Auth.js owns
sessions, Prisma owns PostgreSQL access, and Zod schemas define the
untrusted-input boundary. Payments support COD and Paymob (HMAC-verified
webhook). No separate backend service.

## Runtime

- Node.js `22` (see `.nvmrc`; `package.json` engines require `>=20.9.0 <25`).
- PostgreSQL (any version compatible with the committed Prisma migrations;
  verified against PostgreSQL 16).

## Install

```bash
npm ci
```

`npm ci`'s `postinstall` hook runs `prisma generate`, which requires
network access to `binaries.prisma.sh` to fetch the query/schema engine.
In network-restricted environments this step can fail with a `403`; see
"Known limitations" below.

## Environment variables

Copy `.env.example` to `.env` and fill in real values. Required outside
development: `DATABASE_URL`, `AUTH_SECRET`. Payment fields
(`PAYMOB_*`) are only required when `PAYMENT_PROVIDER=PAYMOB`. Full list
and validation rules live in `lib/env.ts`.

## Database setup / migrations

```bash
npx prisma migrate deploy
```

Migrations are forward-only (`prisma/migrations/`). Never use
`prisma migrate dev` or hand-edit an applied migration in production.

## Development

```bash
npm run dev
```

## Build & start

```bash
npm run build
npm run start
```

## Tests

```bash
npm run lint
npm run typecheck
npm test
TEST_DATABASE_URL="postgresql://..." npm test   # also runs PostgreSQL integration tests
```

## Deployment sequence

```text
Install dependencies (npm ci)
  → Configure environment (.env)
  → Apply migrations (prisma migrate deploy)
  → Build (npm run build)
  → Start (npm run start)
```

Migrations are a deliberate, explicit step — Nexora does not run them
automatically at application startup.

**Exception, the Phase 4D address book:** stop every pre-4D application instance *before* `prisma migrate deploy`, run
`scripts/address-rollout-check.sql` after it, and only then start the new application (an old instance still running
after the migration would leave migrated customers with a stale address). See `docs/address-book.md` section 3.

## Testing status

Updated in Phase 9 (2026-12-20). Evidence and commands: `CHECKPOINT_PHASE9.md` and `docs/phase9-*.md`.

- Lint, typecheck (`tsc --noEmit`), unit tests, PostgreSQL integration tests: **PASS** (see `CHECKPOINT_PHASE9.md` for the counts).
- Production build (`next build`) and production start (`next start`): **PASS** on the Phase 9 working tree, run behind a TLS proxy.
- Browser checks in Chromium against the production build (CSP, HTTP statuses, authorization, responsive, axe): **PASS** for what was run;
  the storefront-to-order journey, address-book UI, keyboard/screen-reader passes and real devices are **NOT_TESTED/BLOCKED**
  (`docs/phase9-browser-qa.md` §1 lists every item with its status).
- Official Prisma `migrate deploy` / `migrate status` / `migrate diff`: **BLOCKED** (engine download unreachable); migration SQL was replayed
  with `psql` instead (`docs/phase9-database-verification.md`). This is not equivalent.
- Paymob sandbox, Google Maps with a real key, production infrastructure, external monitoring: **BLOCKED / not available**.
- `npm audit` today: 0 Critical, 4 High, 4 Moderate, all CLI/dev-tool with no application execution path (`docs/phase9-dependency-audit.md`).

## Phase 4 (address, maps, checkout) production readiness

Status after Phase 4F. Automated verification is complete; the items below are what still must happen before production.

**Before the first production deploy of the address book**

- Follow `docs/address-book.md` section 3 exactly: drain every pre-4D instance, back up, migrate, run
  `scripts/address-rollout-check.sql`, and only then start the new application. It was rehearsed on a populated disposable
  database with `psql`; it has not been run with `prisma migrate deploy` (see below).
- Run `prisma migrate status` and `prisma migrate deploy` on a machine that can download the Prisma schema engine (the
  sandbox these phases were verified in cannot), and compare `prisma migrate diff` between the migrations and the schema.
- Use a shared rate-limit store if more than one instance runs (`lib/rate-limit.ts` is per-instance memory).
- Paymob: a real sandbox payment (including the hosted checkout, the callback and the failed-initialization retry path). The
  exact steps are in `docs/paymob.md`; **no real Paymob sandbox evidence exists yet** (Phase 5 was verified by automated tests
  only).

**Phase 9 browser verification (nothing below has been done in a real browser)**

1. Checkout with several saved addresses: the default is preselected; choosing another fills the fields and its map pin;
   "Use a new address" clears both; switching repeatedly leaves no stale pin; keyboard operation of the radio group and screen
   reader announcement of the "edited for this order only" notice.
2. Map pin rules with a live Google Maps key: dragging, clicking and "find on map" lookups; a lookup started and then a
   different address selected (the late result must change nothing); editing street/city withholds the pin; a failed lookup
   keeps the previous pin; the picker works with the CSP in a production build and degrades with no key.
3. Failure handling: an invalid phone or over-long delivery note keeps every typed value (including a map pin and the notes),
   focuses the first invalid field, and the same checkout key is reused on retry; double click does not submit twice.
4. Explicit save: unchecked by default, offered only for a new address, reset on every selection change; the outcome notice
   for cash on delivery; confirm the documented absence of a notice on the Paymob redirect.
5. Arabic and English: right-to-left layout of the address cards, radio group, notes field and notices; mixed Arabic/English
   notes and digits render in order (`dir="auto"`); long street names wrap; the order pages show notes with their line breaks.
6. Cross-device: touch targets of the radio cards and the map; mobile keyboard behavior in the notes field.
7. Two tabs: delete the selected address in one tab and submit in the other (expect the generic "couldn't find that address"
   message and a working retry after reload).

## Integration dependency: public Customer AI routes (Track A patch)

The proxy now lets signed-out visitors reach exactly `/assistant`, `/api/ai/public/chat` and `/api/ai/public/session`; every other
`/assistant/*` and `/api/ai/*` path stays behind sign-in (`docs/track-a-public-ai-route-compatibility.md`). This is a path policy
only. **Anonymous AI is not claimed to work:** the page and handlers belong to the Track B AI-2 checkpoint, which is not merged, and
they must enforce their own feature flags (disabled by default), server-side anonymous identity, quotas, validation, same-origin
checks, tool authorization and output validation. Before release, integrate Track B and run a signed-out end-to-end check with the
flags on and off. Details: `CHECKPOINT_PUBLIC_AI_ROUTES.md`.

## Phase 8 (Customer Support) status

Human customer support (customer conversations, administrator inbox, three in-app notification types); no AI, no attachments, no
external channels. Automated evidence (2026-12-19, PostgreSQL 16, Node 22): full suite **1471 of 1471** with a database and
`SEED_PASSWORD` set on a database built only by replaying all 23 migrations (0 `not ok`, 0 skipped; Phase 7 baseline 1400),
963 tests without a database (957 pass, 6 skipped with an explicit reason, 0 fail), `tsc`, ESLint, `prisma validate`/`generate`,
`next build`, rollback rehearsal (guard refuses when any customer has several conversations; schema after rollback equals the
Phase 7 baseline except the added enum values), query timings and plans at 100,000 conversations / 230,206 messages (every hot
query under 10 ms except substring search by customer name/e-mail, about 93 ms), and browser QA **181 of 181** (EN/AR,
desktop/tablet/360 px, keyboard, polling, offline retry, isolation). `prisma migrate diff` could not run here (engine download
blocked); replay and rollback parity were used instead. **Not scheduled:** a retention purge does not exist yet (owner decision).
**Rate limits are per instance.** Owner decisions: `docs/customer-support.md` section 19. Details: `CHECKPOINT_PHASE8.md`.

## Phase 7 (Notifications) status

In-app customer and administrator notifications from verified server-side events; no external channels. Automated evidence
(2026-12-16, PostgreSQL 16, Node 22): full suite **1400 of 1400** with a database and `SEED_PASSWORD` set (0 `not ok`, 0 skipped;
baseline 1350), 932 tests without a database (925 pass, 7 suites skipped with an explicit reason, 0 fail), `tsc`, ESLint,
`prisma validate`/`generate`, `next build`, a fresh replay of all 21 migrations, a legacy-row upgrade check, query plans at
~200,000 rows (list/cursor/unread-count each under 1 ms) and browser QA 126 of 126 (EN/AR, desktop/tablet/360 px, keyboard).
`prisma migrate diff` could not run here (engine download blocked); schema, indexes, constraints and foreign keys were compared
by hand. **Still no real Paymob sandbox evidence** (callbacks are simulated). **Not scheduled:** the retention purge
(`npm run notifications:purge`) must be run by an operator or an owner-approved scheduler. Owner decisions are listed in
`docs/notifications.md` section 16. Details: `CHECKPOINT_PHASE7.md`.

## Phase 6.1 (financial integrity hardening) status

Corrects five issues from review of Phase 6, each reproduced first: a reload that could record the same refund twice (refund
operations are now issued by the server and consumed once), `NULL` and tab/newline-only notes accepted by the case and refund
`CHECK`s, a late `PAID` callback that could overwrite a just-recorded refund (the callback processor now takes the same Payment
row lock), and a no-database test run that failed on the seed script import. Paymob refund event identity was investigated against
the official documentation and left unchanged (`docs/payment-reconciliation.md` section 12.3). Automated evidence (2026-12-15,
PostgreSQL 16, Node 22): full suite 1337 of 1337 with a database (Phase 6: 1305), 895 tests without one (888 pass, 7 suites skipped
with an explicit reason, 0 fail), `tsc`, ESLint, `prisma validate`/`generate`, `next build`, a fresh database replaying all 19
migrations (schema identical to the test database; parity checker 23 models, 15 enums, 274 checks, 0 problems), 14 deliberate
mutations each detected, and browser QA 142 of 142. `prisma migrate diff` could not run here; the parity checker is a substitute.
**Still no real Paymob sandbox evidence.** Not built, awaiting owner decisions: a correction path for a mistaken refund record, a
second approver, and a retention policy. Details: `CHECKPOINT_PHASE6_1.md`.

## Phase 6 (Admin Core and payment reconciliation) status

Automated evidence (2026-12-14, PostgreSQL 16, Node 22): the full suite passes (1305 tests with a database; baseline 1190), `tsc`,
ESLint, `prisma validate`/`generate`, `next build`, a fresh disposable database replaying all 17 migrations (identical schema to the
incrementally migrated test database), 15 deliberate mutations each detected, and Playwright browser QA of the admin pages in
English and Arabic, desktop and mobile. `prisma migrate diff` could not run here (schema engine download blocked); an own schema
parity checker was used instead and is not a substitute. **Still no real Paymob sandbox evidence, and the backfill has not been run
against a copy of production data.** Details: `CHECKPOINT_PHASE6.md`.

## Phase 5.1 (Paymob callback integrity) status

Corrects three issues from an independent review of Phase 5, each reproduced first on the Phase 5 code: a refund classified full or
partial from the unsigned `refunded_amount_cents`; correlation through the unsigned `merchant_order_id`; and no comparison of the
signed `integration_id`. Automated evidence (2026-12-07, Node 22.23.5, PostgreSQL 16.15): the full suite passes (1190 tests with a
database, 876 with the PostgreSQL-backed suites skipped without one), `tsc`, ESLint, `prisma validate`/`generate` (engine path pre-set;
generated client identical), `next build`, and a fresh disposable database with all 16 migrations (105 Paymob/replay DB tests pass
there). 14 deliberate mutations of the new protections were each detected. **Still no real Paymob sandbox evidence: how Paymob
actually reports refunds, voids and captures has not been observed.** Until it is, refunds are reported and flagged, never
classified, and the operator must reconcile them in Paymob. The unmatched/non-applied callback reasons are log-only; retain and alert
on `commerce.payment.reconciliation_required`.

## Phase 5 (Paymob) status

Automated evidence (verified 2026-12-05 on Node 22 and PostgreSQL 16.15 with all 16 migrations applied by `psql`): the full
suite passes (1133 tests with a database; 850 with 6 PostgreSQL-backed skips without one), plus `tsc`, ESLint, `prisma
validate`/`generate` (engine path pre-set), and `next build`. 21 deliberate mutations of the payment protections were each
detected by the tests. The tests simulate the Paymob network call and sign callbacks themselves: this is **not** a Paymob
sandbox transaction and no browser was used.

Operational notes: enabling Paymob requires all four `PAYMOB_*` credentials and an HTTPS `PAYMOB_BASE_URL` (checked at startup);
COD-only deployments need none and the webhook answers 503. Monitor `commerce.payment.reconciliation_required`. Refunds are
unsupported by design, and abandoned hosted checkouts stay `PENDING` until an admin cancels (no expiry job). See `docs/paymob.md`
for the full list of limitations.

## Nexora Intelligence (Track B / AI-1) release status

*Added 2026-12-05.* AI-1 is **not releasable**. With every `NEXORA_AI_*` flag off (the default) the application needs no AI configuration and
behaves as before; keep it that way in production. Before any AI surface is enabled in production the production gate in
`docs/track-b-parallel-execution.md` section 4 must pass, including a provider decision and adapter, shared rate limiting for multi-instance
deployments, a retention scheduler running `scripts/ai-purge-expired.ts`, Track C validation of the merged tree, and the AI-8 adversarial suites.
Browser verification of the two chat pages has **not** been done (nothing was run in a real browser); it joins the Phase 9 browser checklist.

## Scaling

- Rate limiting is in-memory and per process (`lib/rate-limit.ts`), and fails open above 50,000 keys. Correct for one Node.js instance only.
  For serverless or multiple instances a shared store is required **before launch** (design in `docs/phase9-security-review.md` §8; owner decision #12).
- Public price-sorted pages (`sort=price-low|price-high` on `/search` and `/categories/*`) rank **all** matching products in Node memory:
  440-650 ms at 20,000 products and 2.3 req/s under 20 concurrent clients (`docs/phase9-performance-review.md` P1). Fine below ~5,000 active products.
- Admin Support search is a sequential scan: ≈130-145 ms at 100,000 conversations; no index justified yet.
- No caching/queue infrastructure beyond Next.js's own caching is in use. Introduce it only when measured load makes it necessary.

## Phase 9 (QA and production readiness) status

Baseline `32798ee` (Phase 8). Fixed and regression-tested: CSP violations on every page; HTTP 200 for missing/foreign resources and redirects;
HTML 307 instead of JSON 401 for protected APIs; checkout/cart/reconciliation horizontal overflow on phones; 10 unlabeled admin selects,
orphaned list items in the support thread and six keyboard-unreachable scroll regions; schema drift (8 findings, schema-side only);
in-range dependency fixes (Critical `cross-spawn`). Re-tested with no defect: admin data in RSC payloads, foreign-vs-random ID enumeration, open redirect, cookie flags.
Open and **blocking only for specific deployment choices**: topology/rate-limit store (#12), Paymob sandbox for online payments (#13), a tested backup (#21).
Full list: `docs/phase9-owner-decisions.md`. Handoff to Track C: `docs/PHASE9_TRACK_C_INTEGRATION_HANDOFF.md`. **Nexora is not declared 100% complete.**

## Known limitations of the Phase 9 verification environment

- The Prisma schema engine cannot be downloaded here (`getaddrinfo ENOTFOUND binaries.prisma.sh`; earlier phases saw `403`), so `migrate deploy/status/diff`
  are unverified; `prisma validate` and `generate` run with a stub engine. Run them where the engine is reachable.
- No Paymob credentials, no Google Maps key, no real devices or screen readers, no production infrastructure.
- A single shared CPU hosted the app, the browser and PostgreSQL: timings are relative, not capacity figures.

Outside this sandbox, with normal network access, none of the above
apply.

## Customer Intelligence (Track B / AI-2.1) release status
All AI flags remain off by default and no live provider is selected. Details: `CHECKPOINT_AI2_1.md` and `docs/customer-intelligence.md` section 13.

Blockers before enabling Customer AI for signed-in customers: choose and test a real provider (AI-8); configure and observe the scheduled purge; set `NEXORA_AI_*` limits deliberately; set `NEXORA_AI_CUSTOMER_ENABLED` only after the owner decisions that affect content (AI2-D1 to D6) are made or accepted as unavailable; have the Arabic strings reviewed.
Additional blockers for anonymous visitors: Track A public-route change (AI2-T1); an edge rate limiter that overwrites the client address; owner decision AI2-D7 and a budget; the canonical `NEXT_PUBLIC_APP_URL`.
Browser QA was done in Chromium against `next dev` only.

## Track C Competition Preview note (Phase 9 + AI-2.1)

The two tracks' sections above are kept verbatim. The preview integration changes none of their conclusions: it is **not** a production release.
Added, shared risk: Track B's anonymous AI limiter uses Track A's per-process in-memory limiter table (fail-open above 50,000 keys), so an anonymous flood on one
instance could also weaken login/signup throttling there. Keep the anonymous assistant off outside a controlled room until a shared or edge limiter exists
(Phase 9 owner decision #12). See `PHASE9_AI2.1_COMPETITION_INTEGRATION_REPORT.md` section 11-12.
