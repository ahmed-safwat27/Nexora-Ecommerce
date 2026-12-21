# Checkpoint: Commerce Phase 6.1, Financial Integrity Hardening

Track A. Built on `Nexora_PHASE6_checkpoint.zip` only (SHA-256 `8a0d36cde58941061ded1e6ddd26014dd80d3195a376f9ea0ecaada094c4f776`,
matches the hash in the brief). Branch `track-a/phase-6.1-financial-integrity`; baseline tag `phase6-checkpoint` (commit `a354269`).
Track B (Nexora Intelligence) is not merged and not touched. Phase 7 was not started.

The archive SHA-256 values of this checkpoint and of the Git bundle cannot be stored inside the archive itself. They are in the
delivery message and in `SHA256SUMS_PHASE6_1.txt` that accompanies the archive.

## 1. Correction to the Phase 6 report

The Phase 6 report said the full suite had "fail 0". Two suites (`paymob-db.test.ts`, `paymob-integrity-db.test.ts`) had failing
`after` cleanup hooks: Phase 6 foreign keys from reconciliation cases and refund records blocked deleting their test payments.
Node's pass/fail counters did not show this. Phase 6.1 fixes the hooks, and every verification in this report also searches the
output for `not ok`, not only the `# fail` counter. The tests themselves were passing; the defect was in test cleanup only.

## 2. Findings: reproduction, root cause, correction

| | Reproduced? | Root cause | Correction |
| --- | --- | --- | --- |
| A. Duplicate refund on reload | Yes, on unchanged Phase 6 code: two records for one external refund | The pages created a random idempotency key on every render, so the re-rendered form after success carried a fresh key. With no provider reference, nothing else identified the refund | Server-issued, single-use refund operations (section 3) |
| B. Blank notes accepted | Yes, in PostgreSQL: a RESOLVED case with a `NULL` note and a manual link with a `NULL` link note were accepted. Also found: tab- or newline-only notes passed | A `CHECK` that evaluates to `NULL` passes, and `btrim` removes only spaces | New migration: `IS NOT NULL AND note ~ '[^[:space:]]'` on both case checks and on the refund reason and reference checks |
| C. Paymob event identity | Investigated, not a defect | See section 6 | No code change; tests and documentation |
| D. Refund versus callback race | Yes, deterministically: final status `PAID` with a recorded 100.00 refund | The event processor read the payment without a lock and wrote the status unconditionally (lost update) | `FOR UPDATE` on the Payment row, a fresh re-read, and a guarded write |
| E. No-database mode | Yes: 1 failure (`seed-admin`, `DATABASE_URL is not defined`) | The test imported the seed script, which connects on import | Test imports the pure `lib/dev-admin-seed`; explicit skip reasons |

## 3. Refund idempotency lifecycle (finding A)

A new table, `PaymentRefundOperation`, is the minimum that works. A key derived from the payment and the refund count would still
change after success, so the re-rendered form would again carry a key the server had never seen; the identity must be issued by the
server and survive until used.

1. **Open.** The administrator clicks **Start recording a refund**. The server locks the Payment, checks that it is a Paymob payment
   in `PAID` or `PARTIALLY_REFUNDED`, and creates or returns the single open operation (partial unique index: at most one open
   operation per payment). Opening writes no audit event because it changes no financial state.
2. **Reload.** The page shows the same form with the same operation id.
3. **Record.** One transaction: re-read the administrator's role, lock the Payment, look for an existing record with this key, check
   provider, reference, amount and status (Phase 6 error priorities kept), check the operation is open and belongs to this payment,
   check the case, insert the record, consume the operation (`UPDATE ... WHERE consumedAt IS NULL`, count must be 1), audit.
4. **Retry.** Same operation with the same content: "already recorded". Same operation with different amount, currency, reference,
   external date or case: refused as an idempotency conflict. Free-text reason is not compared.
5. **Reload after success.** No form until a new explicit **Start recording a refund**.
6. **New partial refund.** Start a new operation; the remaining-amount and duplicate-reference rules still apply.
7. **Never authorization.** An id the server did not issue, or issued for another payment, or already consumed, is refused with
   `OPERATION_NOT_OPEN`. Deduplication does not use the amount alone and does not need the provider reference.
8. Legacy Phase 6 records (random keys) still retry correctly.

## 4. Schema and migration changes

Both migrations are additive; the Phase 6 migration file is unchanged; 19 migrations in total.

- `20261215090000_refund_recording_operations`: table `PaymentRefundOperation`, partial unique index
  `PaymentRefundOperation_one_open_per_payment`, `CHECK (consumedAt IS NULL OR consumedAt >= openedAt)`, `RESTRICT` foreign keys.
- `20261215091000_reconciliation_note_checks`: first counts rows that would violate the stricter rules and, if any, stops with a
  message giving the counts (it never rewrites financial data); then replaces `PaymentReconciliationCase_resolution_check`,
  `_manual_link_check`, `PaymentRefundRecord_reason_not_blank_check` and `_reference_not_blank_check`.
- Retention: operations are kept (restrict foreign keys). Rollback: the previous application ignores the new table; drop
  `PaymentRefundOperation` and restore the Phase 6 check definitions, only before any refund is recorded through the new flow.

## 5. Concurrency results (finding D)

`tests/integration/refund-webhook-race-db.test.ts`, 5 tests, real PostgreSQL and the real webhook route. The administrator side
holds an open transaction at a gate; the webhook is delivered; the test waits until the webhook is blocked on the lock (via
`pg_stat_activity`) or has settled; then the gate is released. Nothing relies on sleeping. Covered: a callback that read the payment before the refund committed; a repeated `PAID` callback for the same transaction; a delayed `PAID` for another transaction (held for review); callbacks delivered before versus during the refund ending in the same state; and many callbacks plus a refund in parallel ending with the refund intact and one ledger row. On the unchanged Phase 6 code the first test failed (status `PAID`, ledger 100.00). Locking
order is Payment first everywhere. The Phase 6 rule "a `PAID` event for a payment that is already `PAID` is a second collection"
and the single-paid-collection constraint are unchanged.

## 6. Paymob event identity (finding C)

Verified from Paymob's official documentation: the transaction callback describes `refunded_amount_cents` as the total refunded and
says a transaction can have more than one partial refund; the refund-transaction page says the parent transaction's callbacks carry
`is_refunded: true` and the refund's own callback carries `parent_transaction`; the HMAC page does **not** list
`refunded_amount_cents`, `parent_transaction` or `merchant_order_id` among the signed fields.

Therefore, with the code unchanged: parent-transaction refund-flag callbacks get the identity `transaction:<id>:REFUND_REPORTED`,
and two partial-refund callbacks with the same signed content collapse into one event and one case (they cannot be told from a
redelivery, and no identity is invented from unsigned fields). A child transaction uses its own signed id, so distinct children
give distinct cases. Nexora does not claim that every partial refund callback produces a case. Administrators can record any number
of independently verified refunds regardless. `tests/integration/paymob-refund-identity-db.test.ts` (4 tests) pins this.

**Not stated by the documentation and unverified until a real sandbox run:** whether each refund, void or capture sends its own
callback, retry behaviour, and the exact meaning of the parent/child flags in each case. Real sandbox evidence remains external.

## 7. Direct CHECK constraint results (finding B)

`tests/integration/reconciliation-constraints-db.test.ts`, 8 tests, raw SQL against PostgreSQL, repeatable and leaving no rows:
`NULL`, empty, space-only, tab-only and newline-only notes are rejected for resolved cases, manual links, refund reason and refund
reference; valid notes and the legitimate review, resolve, dismiss and link paths still work through the application. Two further
tests build a private schema with Phase 6 data: the migration preserves valid rows, and it refuses to run, with counts in the
message, when an offending row exists.

## 8. Tests (exact results)

| Run | Result |
| --- | --- |
| Full suite with PostgreSQL | 1337 tests, 280 suites, 1337 pass, 0 fail, 0 cancelled, 0 skipped; no `not ok` lines (Phase 6: 1305) |
| Suite without any database variable | 895 tests, 888 pass, 0 fail, 0 cancelled, 7 skipped suites, each with the reason "TEST_DATABASE_URL is not set (PostgreSQL integration test)" (Phase 6 without a database: 893 tests, 1 fail) |
| New tests | race 5, refund operations 14, constraints 8, Paymob identity 4, seed re-export 1 (32 added; the others kept) |
| `npx tsc --noEmit` | clean |
| `npx eslint .` | clean |
| `prisma validate`, `prisma generate` | OK (engine path stubbed; see section 10) |
| `next build` | succeeded on the Phase 6.1 sources; repeated on the extracted archive (section 12) |
| Phase 5.1 preservation guards | included in the full suite, all pass |

Changed existing tests, each keeping its intent: the three "newest migration" guards now assert the exact list of migrations after
Phase 4D; `paymob-db` and `paymob-integrity-db` cleanup hooks (section 1); `seed-admin` imports the pure helper and keeps a
conditionally skipped check that the seed script re-exports it; every `skip: !databaseUrl` carries a reason; the existing refund
recording tests use server-issued operations. No PostgreSQL test was weakened.

## 9. Mutation tests of the new protections

14 real mutants, each detected, plus one equivalent by design:

N01 operation never consumed; N02 another payment's operation accepted; N03 consumed operation accepted; N04 amount left out of the
conflict comparison; N05 reference left out; N06 open never reuses the existing operation; N07 open skips the eligibility check;
N08 record gets a fresh key instead of the operation id; N09 event-processor lock removed; N10 lock and guard both removed (the
Phase 6 defect); N11 resolution `NOT NULL` removed; N12 link-note whitespace rule removed; N13 link-note requirement removed;
N14 refund reason whitespace rule removed. All KILLED. **N03b** (only the "operation is open" check removed) survives by design:
the consume-count guard still refuses, which is defence in depth. N03 and N14 first survived; the tests added for them (a
hand-consumed operation; refund reason and reference assertions in the migration-on-data test) now kill them.

## 10. Migration verification and its limits

- All 19 migrations replayed on a fresh database with `ON_ERROR_STOP`: no error. `pg_dump -s` of it is identical to the test
  database (the random `\restrict` token lines ignored).
- Own parity checker (`schema.prisma` against the database): 23 models, 15 enums, 274 checks, 0 problems. A negative control on a
  17-migration database reported the missing `PaymentRefundOperation` columns.
- **`prisma migrate diff` was not run**: the Prisma schema engine cannot be downloaded here (the network proxy refuses it). The
  parity checker and the dump comparison are substitutes, not equivalents. `validate` and `generate` ran with a stub engine path.
- The note-checks migration has been exercised on synthetic Phase 6 data only, not on a copy of production data.

## 11. Browser QA

Playwright and Chromium against the production build on a freshly migrated database, English and Arabic, desktop and mobile:
142 checks, 0 failures, including: no form before an operation is started; reload keeps the same operation id; a refused
over-refund keeps the same id; a double click records once; the confirmation survives saving and the form is gone; a reload after
saving offers no form; the Arabic right-to-left panel opens its form. These are my own sandbox runs, not a customer's browser.

## 12. Files changed (Phase 6 to Phase 6.1)

Source: `lib/payments/events.ts`, `lib/payments/recorded-refunds.ts`, `lib/payments/recorded-refund-amounts.ts`,
`lib/actions/reconciliation.actions.ts`, `lib/validators.ts`, `lib/i18n-dictionaries/{en,ar}.ts`, `prisma/schema.prisma`, two
migrations, `components/admin/reconciliation-forms.tsx`, the payment and case admin pages. Tests: see section 8 (new:
`refund-webhook-race-db`, `refund-operation-db`, `reconciliation-constraints-db`, `paymob-refund-identity-db`). Docs:
`docs/payment-reconciliation.md` (section 12 added), `docs/release-readiness.md`, `docs/release-checklist.md`, `docs/roadmap.md`
(status row only; the sequence line is untouched), `README.md`, this file. Commits on the branch, oldest first: `2f1d987`,
`0ff9223`, `cc890c0`, `2f5dadd`, `659513e`, `a72fb58`, then the documentation commit.

## 13. Preserved behaviour

A refund record is an external refund an administrator has verified; Nexora executes no Paymob refund; no unsigned callback field
sets a refund amount; no unsigned merchant reference selects a payment; `integration_id` is checked after the HMAC; recorded refunds
cannot exceed the payment amount; amounts are integer cents; refund records and audit events are written in one transaction;
refunds never cancel orders or restore inventory; duplicate callbacks stay idempotent; cancelled payment attempts cannot be
retried; the administrator's role is re-read from the database; sensitive mutations keep same-transaction audit writes. The
only Phase 5.1 code touched is the event processor's locking, required by the race test.

## 14. Proposed correction of a mistaken refund record (not implemented)

Records stay append-only. The safest shape is a separate, auditable compensating record: a new table pointing at the original
refund record, with a positive amount, a mandatory reason, the acting administrator and a same-transaction audit event. Net refunded
would be records minus corrections, recalculated under the same Payment row lock, with the status derived from the net. The original
row is never edited or deleted. This needs the owner decisions below first.

## 15. Track B compatibility

Track B files, the AI-1 code and the AI documents were not used or changed. Phase 6.1 touches no Nexora Intelligence file. Phase 7
(notifications) and Phase 8 (support) were not started.

## 16. Deliverables

`Nexora_PHASE6_1_checkpoint.zip`, `Nexora_PHASE6_1.bundle` (branch `track-a/phase-6.1-financial-integrity` and tags
`phase5.1-baseline`, `phase6-checkpoint`), `SHA256SUMS_PHASE6_1.txt`, this report. The Phase 4F, 5, 5.1 and 6 archives were not
modified.

## 17. Status by category

**Implemented and verified (automated tests, mutation tests, browser QA):** refund operations and the reload scenarios, the note
checks, the callback/refund race fix, the no-database mode, Phase 5.1 preservation.

**Implemented but externally unverified:** how real Paymob sends refund, void and capture callbacks; the new migration on real
production data.

**Deliberately deferred:** correction path for a refund record; second approver; retention policy; audit-log browsing page;
granular roles; Paymob refund execution; notifications (Phase 7); support links (Phase 8).

**Blocked by environment:** `prisma migrate diff`; a real Paymob sandbox.

**Owner decisions required:** how a mistaken refund record is corrected (section 14); whether recording a refund needs a second
approver; how long cases, refund records and operations are kept (currently forever).

## 18. Limitations worth knowing

- Reproduction of A, B and D was done on unchanged Phase 6 code in a scratch test outside the repository.
- Two partial-refund callbacks with identical signed content share one case (section 6).
- The admin shell overflows on narrow phones, a Phase 6 and earlier issue, left alone. `scripts/phase5b-admin-integration-check.mjs`
  contains a disposable default database password string from the baseline, untouched.
