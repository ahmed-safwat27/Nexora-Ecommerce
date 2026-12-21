# Checkpoint: Track A, Phase 5 (Paymob)

> **Correction (Phase 5.1, 2026-12-07).** Three statements below were corrected by `CHECKPOINT_PHASE5_1.md`: refunds are **no longer**
> classified `REFUNDED` / `PARTIALLY_REFUNDED` from a callback (the refunded amount is unsigned); correlation by the unsigned order
> reference was **removed**; and the callback's integration id **is now compared**. The rest of this report is unchanged and is the
> historical Phase 5 record.


Baseline: `Nexora_PHASE4F_checkpoint.zip` (unchanged, preserved). Scope: Commerce Phase 5 only. No Phase 6+ work, no Nexora
Intelligence code or documentation, nothing taken from or written to Track B.

**Status: implemented and verified by automated tests. Real Paymob sandbox evidence is OUTSTANDING. No browser testing was done.**
The full contract, sources and the manual sandbox checklist are in `docs/paymob.md`.

Label key: **[V]** implemented and verified (automated) · **[U]** implemented but externally unverified · **[D]** not implemented
by design · **[B]** blocked · **[L]** deferred to a later phase.

## 1. Environment

Node 22.23.5, npm 10.9.9, PostgreSQL 16.15 (a disposable local cluster, database `nexora_p5`). The Prisma schema engine cannot be
downloaded in this sandbox (`binaries.prisma.sh` unreachable), so `npm ci` was run with `--ignore-scripts`, and the 16
migrations were applied in order with `psql` (20 tables). Test environment variables: `DATABASE_URL`, `TEST_DATABASE_URL`,
`AUTH_SECRET` (placeholder) and `SEED_PASSWORD` (12+ characters, required by `tests/seed-admin.test.ts` at import; not a code
defect). No real credential was used anywhere.

## 2. Initial audit (Phase 4F baseline)

"Verified" below means confirmed by reading the code and, where stated, by the official Paymob pages; documentation claims were
not taken as evidence.

| Area | Existing implementation | Verified behavior | Missing / defect | Change | Tests |
| --- | --- | --- | --- | --- | --- |
| Country | `buildPaymobIntention` mapped `Egypt`/`EG` only | `Egypt`, `EG` mapped; `مصر` passed as typed (the documented gap) | Defect | `normalizePaymobCountry` | `paymob-country` |
| Intention request | `POST /v1/intention/`, `Token` auth, cents, integer integration id, `special_reference`, items = amount | Matches the official Create Intention page | No timeout; accepted the intention `id` in place of `intention_order_id` (uncorrelatable); secrets not leaked | 10 s timeout; `intention_order_id` required; clean errors | `paymob-contract`, DB |
| Order/payment consistency | Order committed first; provider call outside the transaction; per-attempt idempotency key; new attempt per retry | Confirmed by DB tests (one order, stock once, correct amount, delivery notes not sent, COD unchanged) | None found | none | `paymob-db` |
| Webhook auth | Content-Type, 256 KiB limit, schema, 20-field SHA-512 HMAC, constant-time compare, unique event id | Canonical string matches Paymob's published sample; auth runs before any DB access | Limit enforced after the whole body was read; DB failure answered 400; non-transaction (TOKEN) callbacks answered 400 | bounded stream read; 400 vs retryable 500; ignore non-transaction types | `payment-webhook-route`, DB |
| Event processing | Idempotent unique event; transitions; late success on a failed attempt; partial-unique-index guard | Idempotency and late success confirmed | **No amount/currency check**; non-applied authenticated collections silent; `paidAt` rewritable; **unique-violation not recognized under the pg adapter** (race misreported) | amount/currency check; reconciliation log + audit row; `paidAt` stable; robust detection | DB |
| Status mapping | `is_refunded`→`REFUNDED`, success→`PAID` | Fine for ordinary outcomes | Partial refund shown as full; uncaptured authorization as `PAID`; child transactions as collections | amount-aware mapping; `AUTHORIZED`; child transactions ignored | `paymob-contract`, DB |
| Return page | Looked for an `NX-…` in `order`; else the latest online order | Never wrote anything | Paymob sends a numeric `order` id, so the wrong order could be shown | resolve by provider order id or `NX-…`, scoped to the customer | `paymob-db`, `paymob-return-and-view` |
| Order page | Retry only after `FAILED` | Showed the persisted state | No notice or resume while waiting; no recovery from a stalled initiation | notice, Continue, Retry-on-stall | `paymob-return-and-view`, DB |
| Config | Conditional validation of four `PAYMOB_*` values | COD-only boots without them | Non-HTTPS base URL failed only at first use | startup check | `paymob-config` |
| Refunds | `refundPayment` throws | Confirmed; no refund endpoint is called anywhere | none (by design) | none; tests added | `paymob-security-guards`, DB |
| Test coverage | existing provider/utils unit tests | Event processor, webhook route and return page had **no direct tests** | Gap | 133 new tests | all new files |

## 3. Confirmed defects fixed [V]

1. Concurrent double collection was misreported: under `@prisma/adapter-pg` the `P2002` metadata has no `target`, so `isUniqueViolation`
   never matched `Payment_order_single_paid_collection`; the database blocked the second collection but the handler rethrew.
2. Return page resolved the wrong order for customers with several online orders.
3. Callback amount and currency were never compared with the persisted payment.
4. Authenticated collections that could not be applied (payment cancelled mid-checkout, second collection, mismatch) were dropped silently.
5. A repeat `PAID` could overwrite `paidAt`.
6. Intention `id` accepted as the provider order id (a paid order that could never be confirmed).
7. No outbound timeout.
8. Webhook body bounded only after a full read; DB failure treated as a rejected callback; TOKEN callbacks answered 400.
9. Partial refund shown as `REFUNDED`; uncaptured authorization shown as `PAID`; child transactions read as collections.
10. `مصر` not mapped to `EG`.
11. No pending/resume/stall handling on the order page.
12. A non-HTTPS Paymob base URL was only rejected at first use.

The child-transaction handling (part of items 8 and 9) and the 5-minute stall window are **[U]**: their real-world assumptions are unproven (see section 9).

## 4. Changed files

Modified: `lib/payments/providers/paymob.ts`, `lib/payments/providers/paymob-utils.ts`, `lib/payments/types.ts`,
`lib/payments/events.ts`, `lib/env.ts`, `app/api/payments/paymob/webhook/route.ts`,
`app/(root)/payment/paymob/return/page.tsx`, `app/(root)/order/[id]/page.tsx`, `lib/i18n-dictionaries/en.ts`, `lib/i18n-dictionaries/ar.ts`,
`docs/checkout-address-fields.md`, `docs/architecture.md`, `docs/release-checklist.md`, `docs/release-readiness.md`, `docs/roadmap.md`
(only the Phase 5 row).

New: `lib/payments/body.ts`, `lib/payments/online-payment-action.ts`, `lib/payments/return-order.ts`, `lib/payments/return-reference.ts`,
`docs/paymob.md`, `CHECKPOINT_PHASE5.md`, and the eight test files below.

Unchanged by design: `lib/actions/order.actions.ts` (byte-identical to Phase 4F; its SHA-256 pin still passes), `prisma/` (no schema
change, **no migration added**, still 16), `package.json` and the lockfile (**no dependency change**), `lib/generated/`, all Track B / AI-0
documentation.

An attempted change to `placeOrderAction` (redirect to the saved order after a failed first initiation) was **reverted** because
an existing Phase 4F test pins the current contract; it is recorded as a limitation, not a fix.

## 5. Tests added (133)

| File | Tests |
| --- | --- |
| `tests/paymob-country.test.ts` | 5 |
| `tests/paymob-contract.test.ts` | 24 |
| `tests/payment-webhook-route.test.ts` | 10 |
| `tests/payment-webhook-route-cod.test.ts` | 1 |
| `tests/paymob-config.test.ts` | 8 |
| `tests/paymob-return-and-view.test.ts` | 9 |
| `tests/paymob-security-guards.test.ts` | 18 |
| `tests/integration/paymob-db.test.ts` (PostgreSQL) | 58 |

The database test uses real Prisma, real PostgreSQL transactions and the partial unique index with genuinely parallel connections, the real
`placeOrderAction`/`retryPaymobPaymentAction`, the real provider, route, event processor and return page. Only `server-only`, `next/cache`,
`@/auth` and the outbound Paymob `fetch` are simulated, and callbacks are signed by the test with the test secret.
It covers: successful and failed payment, abandoned checkout, browser refresh and repeated return visits, return before the webhook,
provider failure (503 and unreachable) and retry, delayed/duplicate/simultaneous webhooks, modified/missing/invalid/malformed/oversized
callbacks, late callbacks, conflicting states, amount and currency mismatch, a payment collected after cancellation, two attempts racing,
refund/void/token callbacks, and ownership of the return page.

## 6. Commands and results

| Command | Result |
| --- | --- |
| `npm ci --ignore-scripts` | ok (the `postinstall` `prisma generate` cannot download its engine here) |
| Baseline `npm test`, with database and `SEED_PASSWORD` | 1000 tests, 1000 pass |
| `npm test`, with database | **1133 tests, 248 suites, 1133 pass, 0 fail, 0 skipped** |
| `npm test`, no database (`TEST_DATABASE_URL` unset) | 850 tests, 844 pass, 0 fail, 6 skipped (PostgreSQL-backed suites) |
| `npx tsc --noEmit` | passes |
| `npx eslint .` | exit 0 |
| `PRISMA_SCHEMA_ENGINE_BINARY=/bin/true npx prisma validate` | schema valid |
| `PRISMA_SCHEMA_ENGINE_BINARY=/bin/true npx prisma generate` | client regenerated; `diff -r` against the committed `lib/generated` is empty |
| `npm run build` (`NEXT_PUBLIC_APP_URL` set to a placeholder HTTPS URL, required by the project's production env check) | passes; `/api/payments/paymob/webhook` and `/payment/paymob/return` are dynamic |
| `prisma migrate diff` / `migrate deploy` | **[B]** schema engine cannot be downloaded. Applying the SQL with `psql` is not equivalent to `migrate diff` and is not claimed to be. |

Diff against the Phase 4F tree: exactly the files listed in section 4 (checked with `diff -rq`, excluding `node_modules`, `.next` and generated TypeScript info).

## 7. Mutation checks [V]

21 deliberate breaks of payment protections were applied one at a time and each made at least one test fail; every file was restored and
checksum-verified afterwards: skipped HMAC verification; dropped amount comparison; dropped currency comparison; pre-fix unique-violation
detection; child transactions read as collections; partial refund as full; no outbound timeout; intention id accepted as provider id; Arabic
country unmapped; unknown country coerced to Egypt; return page ignoring Paymob's order id; return lookup not scoped to the customer; unbounded
body read; second collection on a paid payment applied; same plus `paidAt` rewritten; skipped already-collected check; authorization read as paid;
processing failure answered as 400; TOKEN callbacks rejected; non-HTTPS base URL allowed; a return page that writes a payment.
Two initially survived and were corrected: the intention-id test used a non-numeric id (a numeric id case was added), and a first `paidAt`
mutation targeted unreachable defense-in-depth (the real intercept was mutated instead).

## 8. Official Paymob documentation

Read in full on **2026-12-05** (page dates in parentheses): Create Intention
`https://developers.paymob.com/paymob-docs/developers/intention-apis/create-intention` (2026-10-15); HMAC Transaction Callback
`https://developers.paymob.com/paymob-docs/developers/webhook-callbacks-and-hmac/hmac/hmac-transaction-callback` (2026-06-01); Transaction
callbacks `https://developers.paymob.com/paymob-docs/manage-callback/transaction-callbacks` (2026-06-01). The Update Intention and Unified Checkout
redirection pages were seen only as search excerpts and are not relied on. What the pages do not say (how a refund, void or capture appears in a
callback; intention expiry; redelivery after a non-2xx) is listed as unverified.

## 9. Security, consistency and remaining risks

Security findings: credentials are read only by `lib/env.ts` and `lib/payments/index.ts`, are not reachable from client components, and appear in no
log or error message (tested, including a failing startup); the webhook authenticates before any database read or write; the browser return page and
order page never write (a source guard and DB assertions); logs carry identifiers only, never payloads, card data, signatures or secrets;
the only outbound call is intention creation.

Consistency findings: the order and its stock deduction are committed before any Paymob call; a failed call creates no second order and deducts no
stock again; retries create one new attempt with its own provider order id and the persisted total; only one payment per order can ever be `PAID`
(database index, now correctly recognized); the amount sent to Paymob and the amount a callback must match are the persisted order total; COD behavior is unchanged.

Remaining risks and limitations:

- **[U]** No real Paymob sandbox evidence. Unproven assumptions: `amount_cents` always equals the intention amount (a mismatch means a real `PAID`
  event is held for reconciliation instead of confirming the order, so verify this first); refund/void/capture callbacks arrive as children with
  `has_parent_transaction = true`; callback URLs are configured on the integration in the dashboard (Nexora does not send them); an expired intention behaves as assumed.
- **[L]** Abandoned or expired hosted checkouts stay `PENDING` (Paymob sends no callback) until an admin cancels; there is no expiry job, and the Continue link may reach an expired page.
- **[L]** A customer who pays two attempts is recorded once and flagged for refund; the money is returned only by a manual Paymob refund.
- **[L]** After a failed first initiation the checkout form shows its error (Phase 4F contract, deliberately unchanged); the customer re-submits or opens the order list.
- **[L]** `integration_id` is not compared; webhook requests are not rate-limited; per-intention `notification_url`/`redirection_url` are not used.
- **[D]** Refund execution is not implemented. `refundPayment` throws, no refund/void/capture endpoint is called anywhere (tested), and provider-side refunds
  are only reported as `REFUNDED`/`PARTIALLY_REFUNDED`. Stock is never restored by the webhook.
- **[L]** Inherited dependency audit findings were not re-assessed (`npm audit` was not run); record them for Phase 9. No Paymob-specific issue required a dependency change.
- Environment caveats: the Prisma engine could not be downloaded here, and tests need `SEED_PASSWORD`.

## 10. Archive

`Nexora_PHASE5_checkpoint.zip`: the complete project source and documentation (everything in the Phase 4F archive plus the changes above), a single top-level
`Nexora/` directory like the baseline. Excluded: `node_modules`, `.next`, `*.tsbuildinfo`, any `.env*` file other than `.env.example`, credentials, database dumps
and temporary files. `Nexora_PHASE4F_checkpoint.zip` and all earlier archives are not modified.
