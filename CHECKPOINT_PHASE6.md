# Checkpoint: Commerce Phase 6, Admin Core and Payment Reconciliation

Track A. Built on `Nexora_PHASE5_1_checkpoint.zip` only. Branch `track-a/phase-6-admin-core`; baseline commit
`87d2eb3dacb517829baee65613c5c43fcd3ebb19` (tag `phase5.1-baseline`). Track B (Nexora Intelligence) is not merged and not touched.

The archive SHA-256 values of this checkpoint and of the Git bundle cannot be stored inside the archive itself. They are in the
delivery message and in `SHA256SUMS_PHASE6.txt` that accompanies the archive.

## 1. Baseline verification

- Input: `418f0ea0-Nexora_PHASE5_1_checkpoint.zip`, SHA-256 `7f8ad6945e9a7f41cd4ad89010048e8dc0ce6f9225301610d912abc64c255777`
  (matches the hash in the brief).
- The archive carries no Git history, so a clean repository was initialised from its exact contents (commit `87d2eb3`), tagged
  `phase5.1-baseline`, and Phase 6 was committed on top on `track-a/phase-6-admin-core`.
- Baseline test run, before any change: 1190 passed, 0 failed (PostgreSQL 16, `TEST_DATABASE_URL` set). One test
  (`seed-admin`) fails only when `SEED_PASSWORD` is unset; it passes with the variable set.
- Earlier checkpoints (4F, 5, 5.1) and all 16 existing migrations are unchanged.

## 2. Baseline audit matrix

| Area | Existing at baseline | Deficiencies found | Phase 6 change |
| --- | --- | --- | --- |
| Dashboard | Paid-payment revenue, orders, customers, stock cards | Revenue ignored refunds; single-currency assumption; no definitions | Refund-aware, per-currency `getFinancialMetrics`; formula note; open-cases card |
| Products | Create/update/archive/delete, variants | Create not audited; initial stock had no ledger row; deleting a ledgered product hit a raw FK error | `product.created` audit; initial stock ledgered as RESTOCK; delete keeps the product on FK violation |
| Categories | CRUD | Create not audited | `category.created` audit |
| Coupons | Create/update | Inline authorization and audit | Shared authz + audit, in-transaction recheck |
| Customers | Read-only list | None material | Unchanged |
| Inventory | Adjustments with ledger | Inline authorization and audit | Shared authz + audit, in-transaction recheck |
| Orders | Status, cancel, filters | Cancel guard looked at the newest payment only; filter cast `as never`; unbounded items select | Guard checks any payment; validated filter; bounded select |
| Payments | List of some statuses | No refund visibility, no detail page | All seven statuses, filters, refund columns, detail page |
| Payment reconciliation | Log line only | Authenticated-but-not-applied callbacks left no durable record | Durable cases, manual review, recorded refunds |
| Admin authorization | `requireAdminPage`, role string | Not uniform; no in-transaction recheck | `lib/admin/authz.ts` for every action |
| Admin audit trail | `AdminAuditEvent` table, partial use | Not always same-transaction; no metadata sanitization | `lib/admin/audit.ts` |

## 3. Preserved functionality

All 13 Phase 5.1 protections remain and each is named and proved by `tests/integration/phase51-preservation-db.test.ts`
(unsigned `refunded_amount_cents` never trusted; unsigned `merchant_order_id` never selects a Payment; authenticated-id correlation;
`integration_id` after HMAC; unknown callbacks mutate nothing; refund reports keep the last verified status; duplicate callback
idempotency; single paid collection index; no second collection for a collected order; no retry of cancelled attempts; no guessed
order on the return page; Phase 4F replay protections; COD behaviour). `tests/paymob-security-guards.test.ts` is byte-identical.
`PaymentEvent` idempotency is unchanged. The existing storefront, checkout, address, COD and support code was not modified.

## 4. New functionality

- Uniform admin authorization with a database role re-read and an in-transaction recheck (`lib/admin/authz.ts`).
- Same-transaction audit trail with sanitized metadata (`lib/admin/audit.ts`), 18 audit actions.
- Refund-aware, per-currency dashboard metrics with stated definitions (`docs/admin-core.md` section 4).
- Durable payment reconciliation cases, a review/resolve/dismiss workflow, and manual linking.
- Administrator-recorded, externally verified refund records with a partial/full status rule.
- Payments list and detail pages, reconciliation list and case pages, English and Arabic, RTL and LTR.

## 5. Exact files changed (baseline to Phase 6)

- `README.md` (modified)
- `app/(root)/admin/orders/page.tsx` (modified)
- `app/(root)/admin/page.tsx` (modified)
- `app/(root)/admin/payments/[id]/loading.tsx` (new)
- `app/(root)/admin/payments/[id]/page.tsx` (new)
- `app/(root)/admin/payments/page.tsx` (modified)
- `app/(root)/admin/payments/reconciliation/[id]/loading.tsx` (new)
- `app/(root)/admin/payments/reconciliation/[id]/page.tsx` (new)
- `app/(root)/admin/payments/reconciliation/loading.tsx` (new)
- `app/(root)/admin/payments/reconciliation/page.tsx` (new)
- `app/api/payments/paymob/webhook/route.ts` (modified)
- `components/admin/reconciliation-forms.tsx` (new)
- `docs/admin-core.md` (new)
- `docs/architecture.md` (modified)
- `docs/payment-reconciliation.md` (new)
- `docs/paymob.md` (modified)
- `docs/release-checklist.md` (modified)
- `docs/release-readiness.md` (modified)
- `docs/roadmap.md` (modified)
- `lib/actions/admin-operations.actions.ts` (modified)
- `lib/actions/admin.actions.ts` (modified)
- `lib/actions/reconciliation.actions.ts` (new)
- `lib/admin/audit.ts` (new)
- `lib/admin/authz.ts` (new)
- `lib/admin/filters.ts` (new)
- `lib/admin/financial-metrics.ts` (new)
- `lib/admin/payment-admin.ts` (new)
- `lib/admin/reconciliation-admin.ts` (new)
- `lib/enum-labels.ts` (modified)
- `lib/i18n-dictionaries/ar.ts` (modified)
- `lib/i18n-dictionaries/en.ts` (modified)
- `lib/payments/events.ts` (modified)
- `lib/payments/reconciliation.ts` (new)
- `lib/payments/recorded-refund-amounts.ts` (new)
- `lib/payments/recorded-refunds.ts` (new)
- `lib/validators.ts` (modified)
- `prisma/migrations/20261213090000_payment_reconciliation_and_refunds/migration.sql` (new)
- `prisma/schema.prisma` (modified)
- `tests/checkout-4e-guards.test.ts` (modified)
- `tests/helpers/phase6-db.ts` (new)
- `tests/i18n.test.ts` (modified)
- `tests/integration/address-migration-db.test.ts` (modified)
- `tests/integration/address-rollout-db.test.ts` (modified)
- `tests/integration/admin-core-db.test.ts` (new)
- `tests/integration/admin-pages-authz-db.test.ts` (new)
- `tests/integration/dashboard-metrics-db.test.ts` (new)
- `tests/integration/phase51-preservation-db.test.ts` (new)
- `tests/integration/reconciliation-db.test.ts` (new)
- `tests/integration/refund-recording-db.test.ts` (new)
- `tests/payment-webhook-route.test.ts` (modified)
- `tests/phase6-admin-units.test.ts` (new)

Renames inside Phase 6: `lib/payments/refund-math.ts` became `lib/payments/recorded-refund-amounts.ts` and
`lib/payments/refunds.ts` became `lib/payments/recorded-refunds.ts`, so no import path matches the Phase 5.1 source guard
(`payments/refund...`), which stays unedited.

## 6. Schema and migration

One additive migration, `20261213090000_payment_reconciliation_and_refunds`: enums `ReconciliationCaseStatus` and
`ReconciliationReason`, tables `PaymentReconciliationCase` and `PaymentRefundRecord`, indexes, Restrict foreign keys, CHECK
constraints and an idempotent backfill of existing `REFUND_REPORTED` payment events into cases. No existing table or column is
altered. Retention, idempotency, concurrency and rollback: `docs/payment-reconciliation.md` section 6.

## 7. Reconciliation model and idempotency

Case lifecycle `OPEN -> UNDER_REVIEW -> RESOLVED | DISMISSED` (closed states are terminal). `dedupeKey = provider:reason:providerEventId`
is unique and written with `ON CONFLICT DO NOTHING`, so redelivery and racing deliveries produce one case. Cases are linked to a
payment automatically only by the authenticated provider payment id; otherwise an administrator links them manually, and the link
is flagged. Unauthenticated requests create no case and store nothing. A failure to store a case returns a retryable 500.

## 8. Refund model and invariants

Append-only `PaymentRefundRecord`; accepted only for PAYMOB payments in PAID or PARTIALLY_REFUNDED; positive integer-cent amounts in
the payment's currency; the recorded total can never exceed the payment amount (checked under a `FOR UPDATE` lock on the payment);
REFUNDED only when the total equals the payment amount; idempotency key and unique provider refund reference; one audit event per
recorded refund. Recording a refund never restores stock, cancels an order, restores a coupon, writes a RETURN ledger entry,
reopens a cart, or calls Paymob.

## 9. Tests (exact results)

| Check | Result |
| --- | --- |
| Baseline full suite (before changes) | 1190 passed, 0 failed |
| Phase 6 full suite, PostgreSQL available | **1305 passed, 0 failed** (+115 over the baseline's 1190). Without a database: 893 tests, 886 passed, 6 skipped, 1 failed, and that one is `tests/seed-admin.test.ts`, which throws "DATABASE_URL is not defined" without a database (file untouched by Phase 6) |
| `npx tsc --noEmit` | clean |
| `npx eslint .` | clean |
| `prisma validate`, `prisma generate` | OK (schema engine path stubbed, see section 15) |
| `next build` (production) | succeeded |
| Fresh disposable database, all 17 migrations applied with errors fatal | applied; schema identical to the incrementally migrated test database (only pg_dump's random `\restrict` token differs) |
| Own schema-parity checker (`schema.prisma` vs the database) | 22 models, 15 enums, 269 checks, 0 problems; negative control against the 16-migration database reported the missing Phase 6 objects |
| `prisma migrate diff` | **Not run: the Prisma schema engine cannot be downloaded in this environment.** The parity checker above is a substitute, not an equivalent |
| `git diff --check` | clean |

New test files: `tests/integration/reconciliation-db.test.ts`, `refund-recording-db.test.ts`, `dashboard-metrics-db.test.ts`,
`admin-core-db.test.ts`, `phase51-preservation-db.test.ts`, `admin-pages-authz-db.test.ts`, `tests/phase6-admin-units.test.ts`,
helper `tests/helpers/phase6-db.ts`. Existing tests changed on purpose (each security intent kept, reasons in
`docs/payment-reconciliation.md` section 9): `tests/payment-webhook-route.test.ts`, the three "newest migration" guards, and
`tests/i18n.test.ts` (new enum groups).

## 10. Mutation test results

15 deliberate mutations of the new protections were applied one at a time and the relevant tests run (runner outside the
repository). **15 of 15 were detected.** M01 Payment row lock removed; M02 over-refund check weakened; M03 every refund marks
REFUNDED; M04 audit helper no-op; M05 case de-duplication off; M06 already-collected guard forgets refunded states; M07
in-transaction admin recheck removed; M08 session id trusted without the database role; M09 cancel guard newest-payment-only;
M10 net collected ignores refunds; M11 non-authenticated reasons get linked to a payment; M12 initial stock not ledgered; M13
dismiss without the no-refund confirmation; M14 HMAC comparison always true; M15 `integration_id` not checked.
M08 **survived the first run** (the in-transaction recheck masked it); a test that authorization happens before validation was
added and M08 was then killed. The result is therefore 15/15 after one added test, not 15/15 on the first pass.

## 11. Admin authorization evidence

Anonymous visitors are redirected, customers and demoted administrators get no data, on every admin page and Server Action
(`admin-pages-authz-db`, `admin-core-db`, `reconciliation-db`, `refund-recording-db`). Role is re-read from the database;
a demotion during a transaction is refused (`FOR SHARE`); client-supplied actor or role is never used; actions authorize before
validating. Browser QA confirmed a customer session sees only the not-found page.

## 12. Dashboard metric definitions

See `docs/admin-core.md` section 4 (gross order value, collected, recorded refunds, net collected, pending COD, average order
value, per currency, UTC-day windows). Refund reports and open cases are never subtracted. No profit, margin or cost metric.

## 13. Paymob sandbox checks

Done: none against Paymob. Everything was tested with signed, simulated callbacks, which are not real Paymob transactions.
Not done, and still required: observe real refund, void and capture callbacks (field names, child-transaction shape,
`integration_id` presence), redelivery and ordering, and the refund reference format. Listed in `docs/payment-reconciliation.md`
section 10 and `docs/paymob.md`.

## 14. Production blockers

1. Real Paymob sandbox evidence (section 13).
2. The backfill statement has been tested by an integration test but not run against a copy of production data; run the migration
   on a restored production backup first.
3. Phase 9 items: mobile admin shell overflow, monitoring and alerting on case creation, load testing.

## 15. Browser QA

Playwright and Chromium against a production build and a seeded disposable database: 134 of 134 checks passed after fixes
(English and Arabic, desktop and mobile, six admin pages: status, text direction, horizontal overflow compared with an unchanged
page, console errors, headings) plus the full operator flow (start review, over-refund refused with a localized alert, valid refund
recorded, payment remaining amount updated, case resolved, closed case read-only, dashboard figures, unlinked case shows the link
form only, customer sees not-found, anonymous redirected). Problems found and fixed during QA: form values wiped after an error,
success messages disappearing, and a visually hidden table-header text that widened the Arabic mobile payments page.
Not Phase 6 and left alone: the admin sidebar overflows every admin page on narrow phones; Content Security Policy console
messages appear on the public home page; a customer opening an admin URL gets HTTP 200 with a streamed not-found page.
Environment note: the Prisma schema engine is unavailable here, so `validate` and `generate` ran with the engine path stubbed;
the generated client was used by all tests.

## 16. Track B compatibility

Track B files, the AI-1 code and the AI documents were not used or changed. Phase 6 touches no Nexora Intelligence file. The
authorization functions are the documented attachment point for a future permission and approval model.

## 17. Phase 7 and Phase 8 boundaries

No notification is sent for cases or refunds (Phase 7), and no support change was made (Phase 8). Dependencies are listed in
`docs/payment-reconciliation.md` section 11 and `docs/admin-core.md` section 7.

## 18. Deliverables

`Nexora_PHASE6_checkpoint.zip` (complete tree including `lib/generated/`, excluding `node_modules`, `.next`, `.env*`, dumps and
temporary files), `Nexora_PHASE6.bundle` (Git bundle of `track-a/phase-6-admin-core` with the `phase5.1-baseline` tag),
`SHA256SUMS_PHASE6.txt`, and this report. The Phase 4F, 5 and 5.1 archives are untouched.

## 19. Status by category

**Implemented and verified (automated tests, mutation tests, browser QA):** authorization pattern, audit trail, dashboard metrics,
reconciliation cases and workflow, refund recording and invariants, Phase 5.1 preservation, English and Arabic UI.

**Implemented but externally unverified:** handling of real Paymob refund, void and capture callbacks; the migration backfill on
real production data.

**Deliberately deferred:** an admin audit-log browsing page; refund reversal or correction workflow; granular roles; any Paymob
refund execution; notifications (Phase 7); support links (Phase 8); product cost and profit metrics.

**Blocked by environment:** `prisma migrate diff` (schema engine download refused by the network proxy), real Paymob sandbox.

**Owner decisions required:** how a mistaken refund record is corrected; whether recording a refund needs a second approver;
whether Paymob refund execution becomes a later phase; retention period for cases and refund records (currently kept forever);
the roadmap numbering question carried over from the earlier phases.

## 20. Limitations worth knowing

Refund records are append-only; system-created cases have no audit event (no human actor); a second refund report on the same
Paymob transaction id collapses into the first case; a delayed duplicate PAID callback after a refund opens a dismissible case.
