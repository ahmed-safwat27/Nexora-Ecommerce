# Checkpoint: Track A, Phase 5.1 (Paymob callback integrity)

Baseline: `Nexora_PHASE5_checkpoint.zip`. Branch: `track-a/phase-5.1-callback-integrity` (base commit `c67e011` = the extracted Phase 5 archive;
followed by two commits on the branch: the three findings first, then the retry-action guard with this report and the documents; see `git log`). Scope: three callback-integrity findings and the review items in the brief. No Phase 6 work, nothing from
or written to Track B, no AI files touched.

**Status: implemented and verified by automated tests. No real Paymob sandbox transaction was performed, so how Paymob actually reports refunds, voids and
captures is still unobserved.** Details of the contract and the manual sandbox steps are in `docs/paymob.md`.

Label key: **[V]** implemented and verified (automated) · **[U]** implemented, externally unverified · **[D]** not implemented by design · **[B]** blocked · **[L]** deferred.

## 1. Preservation

| Archive | SHA-256 | Changed? |
| --- | --- | --- |
| `Nexora_PHASE4F_checkpoint.zip` | `5edd113ce9019975e59c83aca24195db74077715aab1b9a2ed2bc59d2e435fe2` | no (checked before and after) |
| `Nexora_PHASE5_checkpoint.zip` | `97a9c8581c9561a7165e1fc6e03eb60dc07c99f8c7efcb294398684e3a3364c8` | no (checked before and after) |

`lib/actions/order.actions.ts` (Phase 4F, hash-pinned) differs from Phase 4F by **exactly one clause** (section 4, issue G); the original Phase 4E/4F SHA-256 constant is kept and the
guard now proves that everything else in the pinned functions is byte-identical. `prisma/`, `lib/generated/`, `package.json` and the lockfile are unchanged:
**no migration added, no dependency change.**

## 2. Reproduced issues, root cause and correction

Every issue below was first reproduced on the unmodified Phase 5 code (a script for the unit level and failing PostgreSQL tests for the system level), then corrected.

| # | Issue | Reproduction on Phase 5 code | Root cause | Correction |
| --- | --- | --- | --- | --- |
| A | **Unsigned refund amount decided full vs partial refund** | One signature (computed with `refunded_amount_cents = 2500`) was accepted with the amount changed to 12500: status `PARTIALLY_REFUNDED` became `REFUNDED`. A PostgreSQL test showed the payment stored as `REFUNDED`. | `mapPaymobStatus` read `refunded_amount_cents`, which is **not** in Paymob's 20 HMAC fields. | The field is never read. A signed `is_refunded` now yields `REFUND_REPORTED`: the payment keeps its last verified status, a `PaymentEvent` is stored once, and an error-level `reconciliation_required` (reason `refund_reported`) is logged. |
| B | **Unsigned `merchant_order_id` could select a payment** | A validly signed callback for an *unknown* Paymob order id, carrying a victim's `merchant_order_id`, was **processed** and applied to the victim's payment (PostgreSQL test). Preconditions: a payment that never stored its provider id, plus a validly signed transaction from the merchant's own account. | The event carried `orderReference` taken from the unsigned field, and the processor fell back to it when no exact match existed. | `orderReference` removed from the event type, the provider and the processor. Correlation is the signed `order.id` only. An unmatched authenticated callback is not applied and is reported (`unknown_payment`); the unsigned reference is not logged. |
| C | **Signed `integration_id` never compared** | A validly signed callback with `integration_id` 4242 (configured 99) was accepted as `PAID`. | No comparison. | After the HMAC check, the signed value must equal `PAYMOB_INTEGRATION_ID`; otherwise 200 `ignored`, no state change, error-level report with identifiers only (reason `integration_mismatch`). Verified to run only after authentication (an unsigned foreign callback is 400). |
| D | Child transactions (`has_parent_transaction`) were ignored at **info** level | A PostgreSQL test asserting a reconciliation entry failed. | Money may have moved outside Nexora and nothing alerted anyone. | Behavior unchanged (acknowledged, applied to nothing); now an error-level `reconciliation_required` (reason `child_transaction`) with identifiers only. |
| E | A return with no reference showed the customer's latest online order | PostgreSQL test failed. | Phase 5 kept the older fallback. | No reference now goes to the order list. |
| F | A cancelled payment on a pending order was an unexplained state | view test | `CANCELLED` was grouped with "no action", with no message. | Explanatory notice (EN/AR), still no Retry. See section 4. |
| G | **The retry server action did not enforce that** | A throwaway probe on the Phase 5 code: after an authenticated void left the payment `CANCELLED`, a hand-crafted call to `retryPaymobPaymentAction` created a second attempt (`CANCELLED`, `PENDING`), made one Paymob call and redirected to checkout. | The action checked only "pending, online, EGP, owned by the caller"; the UI merely hid the button. | One clause added to the order lookup: `payments: { none: { status: "CANCELLED" } }`. The caller is sent back to the order page; no attempt, no provider call. A failed attempt, a stalled initiation and a replayed key behave as before. |

Primary fields: every field the provider reads to make a decision is now checked by a test to be inside the HMAC set (the envelope `type`, which can only make Nexora *ignore*
a callback, is the one documented exception).

## 3. Official documentation: guaranteed vs unverified

Read again on 2026-12-07: *Transaction callbacks* (`https://developers.paymob.com/paymob-docs/manage-callback/transaction-callbacks`); the HMAC field list pinned by a test
comes from *HMAC Transaction Callback* (read 2026-12-05). Inquiry endpoints were reviewed from search excerpts only.

- **Documented:** callbacks are sent after a payment or after *any action* on it; the body includes `is_refunded`, `refunded_amount_cents`, `is_voided`,
  `has_parent_transaction`, `order.id`, `order.merchant_order_id`; the HMAC covers 20 listed fields and no others; correlation is by `order.id`.
- **Not documented in what was read (unverified):** how a refund/void/capture is delivered (a child callback? a re-sent original with `is_refunded = true`? with what `success`
  and amounts); whether `is_refunded` is true after a partial refund; whether `refunded_amount_cents` is always present or accurate; whether `merchant_order_id` always equals
  the reference sent; redelivery behavior; whether an inquiry response carries a refunded amount.
- **Independent source considered, not adopted:** transaction-inquiry endpoints use a token from a separate API-key flow (a credential Nexora does not hold) and the attribute
  lists I could see show `is_refunded` but no refunded amount. Not justified without sandbox evidence.
- **Nothing about real refund callbacks was verified**, and nothing here claims it was.

## 4. Review items

- **Child transactions (section 5 of the brief).** The behavior (acknowledge, apply nothing) was **not** changed on assumptions. Only its visibility changed (D above). **[U]**
  for what a real child callback looks like.
- **Cancelled payment on a pending order.** It arises from an authenticated `is_voided` callback on an unpaid attempt (the admin cancelling an order cancels order and payment
  together, so that path never leaves the order pending). Decision: **no self-service retry**: a payment is cancelled only by a merchant-side action, so it is a person's decision, and
  Retry would let the customer re-attempt what the store just stopped. The order stays pending; the page explains and offers no Retry/Continue; an admin decides. No state transition
  was changed. The retry *server action* now refuses it too (issue G): I first documented this as a residual, then proved it with a probe and fixed it with the one-clause change above
  rather than leave a hole behind a hidden button. That function is hash-pinned by Phase 4F, so the pin test was changed to hash the function with exactly that clause removed (same constant) and to
  require the clause exactly once; it still fails on any other change to those functions.
- **No-reference return.** Decision: redirect to the order list. A guess could show a different order from the one just paid for; Paymob's documented redirect always carries `order`.
- **Consequence to plan for in Phase 6:** a reported refund leaves the payment `PAID`, so the admin cancel guard (which refuses to cancel an order whose payment is `PAID`) stays in force
  and there is no admin action yet to record a reconciled refund. Phase 6 should add an authenticated-admin reconciliation action with an admin-entered amount (an authenticated
  administrator is a trustworthy source for it).

## 5. Changed files (exact)

Modified (22): `lib/actions/order.actions.ts` (one clause), `tests/checkout-replay-guards.test.ts` (pin hashes the function without that clause), `app/(root)/order/[id]/page.tsx`, `app/api/payments/paymob/webhook/route.ts`, `lib/i18n-dictionaries/ar.ts`, `lib/i18n-dictionaries/en.ts`, `lib/payments/events.ts`,
`lib/payments/online-payment-action.ts`, `lib/payments/providers/paymob-utils.ts`, `lib/payments/providers/paymob.ts`, `lib/payments/return-order.ts`, `lib/payments/types.ts`,
`docs/architecture.md`, `docs/paymob.md`, `docs/release-checklist.md`, `docs/release-readiness.md`, `docs/roadmap.md` (Phase 5 row only), `CHECKPOINT_PHASE5.md` (a correction banner only),
`tests/integration/paymob-db.test.ts`, `tests/paymob-contract.test.ts`, `tests/paymob-return-and-view.test.ts`, `tests/paymob.test.ts`.
New (3): `tests/paymob-callback-integrity.test.ts`, `tests/integration/paymob-integrity-db.test.ts`, `CHECKPOINT_PHASE5_1.md`.

## 6. Tests

**Added: 57.** `tests/paymob-callback-integrity.test.ts` (21: HMAC field integrity both ways, unsigned-field tampering, the refund trust boundary, integration id, child details),
`tests/integration/paymob-integrity-db.test.ts` (31, PostgreSQL: refund-amount tampering, merchant-reference tampering and cross-customer isolation, integration match/mismatch, child transactions,
no-reference return, cancelled payment, and the retry-action refusal), and 5 in `tests/paymob-return-and-view.test.ts` (cancelled view, order-page source guard).

**Existing tests whose premise was the corrected behavior, updated deliberately** (assertions kept at least as strict; none removed to make a suite pass):
`tests/paymob.test.ts` (asserted the unsigned `orderReference`, now asserts its absence); `tests/paymob-contract.test.ts` (refund-by-amount mapping test replaced by the "never classified"
test; event shape without `orderReference`); `tests/paymob-return-and-view.test.ts` (`CANCELLED` is no longer in the "offers nothing" list because it now reports `paymentCancelled`);
`tests/integration/paymob-db.test.ts` (reference fallback test inverted to prove it no longer correlates; refund test now expects report-only; never-paid refund test; no-reference return).

**Results**

| Command | Result |
| --- | --- |
| Reproduction run on the unmodified Phase 5 code | unit: 9 of 19 failed; PostgreSQL: 13 of 29 failed (A, B, C, D, E, F; G was found afterwards by the probe); the tests that passed were true facts about Paymob's field list and the existing exact-match safety |
| `npm test`, with PostgreSQL | **1190 tests, 263 suites, 1190 pass, 0 fail, 0 skipped** (Phase 5: 1133) |
| `npm test`, no database | 876 tests, 201 suites, 870 pass, 0 fail, 6 skipped (PostgreSQL-backed suites show `# SKIP`) (Phase 5: 850) |
| `npx tsc --noEmit` | passes |
| `npx eslint .` | exit 0 (an unused-variable and a `prefer-const` finding in my new test were fixed by deleting dead code) |
| `prisma validate` / `generate` (`PRISMA_SCHEMA_ENGINE_BINARY=/bin/true`) | valid; regenerated client identical to the committed one |
| `npm run build` (placeholder HTTPS `NEXT_PUBLIC_APP_URL`) | passes; webhook and return routes dynamic. (A first attempt failed only because my `node_modules` was a symlink outside the workspace; Turbopack requires it inside.) |
| Fresh disposable database `nexora_p51_fresh` | all 16 migrations apply, 20 tables, `Payment_order_single_paid_collection` present, `paymob-db`, `paymob-integrity-db` and `checkout-replay-db` suites 105/105 pass, tables empty afterwards |
| `prisma migrate diff` / `migrate deploy` | **[B]** the Prisma schema engine cannot be downloaded here. There is no schema change (empty diff over `prisma/`). The `psql` replay of the 16 migrations is **not** equivalent to `migrate diff` and is not claimed to be. |

**Mutation checks [V]:** 14 deliberate breaks, each made at least one test fail, with every file checksum-restored: refund classified from the unsigned amount; provider emits the
unsigned reference; processor falls back to the reference; integration id not compared; integration mismatch answered as 400; integration compared before the signature; child
transactions logged only at info level; refund report not recorded; refund report applied as a full refund; no-reference return guesses; cancelled payment offered a retry; refund-report
duplicates re-logged; unknown payment not reported; the retry action allowing a cancelled payment (caught by both the behavioral test and the pin). One mutation I first wrote was invalid (unbalanced parentheses, so it "failed" for the wrong reason); I rewrote it and re-ran it.

**Actually run:** everything in the table above, against real PostgreSQL 16.15, with the real route, provider, event processor, return page and order actions.
**Simulated:** the Paymob network call (a recorder replaces `fetch`), callbacks (signed by the tests with a test secret), the session (`@/auth`), and `server-only` / `next/cache`.
**Not performed:** any real Paymob sandbox call, any browser or visual check of the new notice, any production flow. No real credential was used.

## 7. Remaining sandbox requirements and unresolved assumptions

Steps in `docs/paymob.md` ("Sandbox evidence still required") were extended: confirm the callback `integration_id` equals `PAYMOB_INTEGRATION_ID`; observe the real callbacks for a sandbox
void, partial refund and full refund (child? re-sent original? flags and amounts); void an unpaid transaction to see the cancelled-payment page; open the return URL without a query string.
Still unproven **[U]**: callback shapes for refund/void/capture; `amount_cents` always equals the intention amount (a mismatch holds a genuine payment for reconciliation); dashboard callback URL
configuration; unpaid-intention expiry; redelivery after a non-2xx; whether the integration id in a real callback is numeric or a string (both are accepted).

Known limitations **[L]**: the reconciliation reasons exist only as error-level log lines (no table; a schema decision for the owner), so logs must be retained and alerted on; a payment whose attempt never
stored its Paymob order id can no longer be auto-confirmed by a callback (rare; reported as `unknown_payment`); a second partial refund of one transaction reuses the same `REFUND_REPORTED`
event id and is stored once (each child delivery is still logged); no refund execution **[D]**; abandoned checkouts stay `PENDING`; webhook rate limiting; npm audit not run.

## 8. Compatibility for Phase 6 and Track B

- **Types:** `VerifiedPaymentEvent` / `AuthenticatedProviderEvent` lost `orderReference`; their `status` is now `ProviderEventStatus` (`PaymentStatus | "REFUND_REPORTED"`). Any code that built such an event with a reference must drop it.
- **Data:** no schema change. A new `PaymentEvent.providerEventId` suffix `:REFUND_REPORTED` exists for refund reports; no payment status is added. The webhook never sets `REFUNDED` / `PARTIALLY_REFUNDED`, so Phase 6 must not assume those appear
  from Paymob; an admin reconciliation action is the intended way (see section 4). Statuses and transitions are unchanged.
- **Behavior:** the return page no longer falls back to the latest order; `onlinePaymentView` gained an optional `paymentCancelled`; one new i18n key (`paymobPaymentCancelled`, EN and AR).
- **Operations:** monitor `commerce.payment.reconciliation_required`; new reasons `refund_reported`, `integration_mismatch`, `child_transaction`.
- **Track B / AI:** no file under any AI path was touched, and nothing was imported from or merged with Track B. The files above are the whole surface a later integration has to reconcile; the likely overlap
  points are `docs/roadmap.md` (one table row) and the two i18n dictionaries (appended keys) - both append-only edits.

## 9. Archive

`Nexora_PHASE5_1_checkpoint.zip`: complete project source and documentation, a single top-level `Nexora/` directory like the earlier archives; excludes `node_modules`, `.next`, `*.tsbuildinfo`, any `.env*` other
than `.env.example`, credentials, dumps, `.git` and temporary files. Its SHA-256 is published in the final report and in `Nexora_PHASE5_1_checkpoint.zip.sha256` beside it (a checksum cannot be stored inside the
archive it describes). The branch is also provided as `track-a_phase-5.1-callback-integrity.bundle`.
