# Payment reconciliation and refund recording (Phase 6 and 6.1)

Status: implemented in Phase 6; hardened in Phase 6.1 (section 12 lists exactly what 6.1 changed and why). Read this together with [paymob.md](paymob.md) (the Phase 5/5.1 payment rules this builds on) and [admin-core.md](admin-core.md).

## 1. What Phase 6 does, and what it deliberately does not do

Phase 5.1 taught Nexora to refuse, rather than guess, whenever a Paymob callback cannot be applied safely. Those refusals used to leave only an error-level log line. Phase 6 turns each one into a **durable reconciliation case** that an administrator reviews, and gives administrators a way to **record a refund that they already made and verified in the Paymob dashboard**.

**Phase 6 does not execute refunds through the Paymob API.** There is no call to any Paymob refund, void or capture endpoint, no automatic refund initiation, and no code path that classifies a refund from an unverified callback. `PaymobProvider.refundPayment()` still throws, and the Phase 5.1 source guard that forbids refund/void/capture endpoints is unchanged. Recording a refund is bookkeeping about something that already happened outside Nexora.

Recording a refund also never:

- restores stock or writes a `RETURN` inventory entry,
- cancels the order or changes its status,
- restores a coupon use,
- reopens a cart,
- sends a notification (Phase 7) or opens a support conversation (Phase 8).

Cancellation and refund are separate operations. Cancelling an unpaid order restores stock (unchanged Phase 4/5 behavior); refunding a paid order records money that went back to the customer and nothing else.

## 2. Refund report versus verified refund record

| | Refund report | Verified refund record |
|---|---|---|
| Where it comes from | A Paymob callback whose HMAC verified and that says "refunded" | An administrator, after checking the Paymob dashboard |
| Stored as | A `PaymentReconciliationCase` with reason `REFUND_REPORTED` | A `PaymentRefundRecord` row |
| Trusted amount | None. The unsigned `refunded_amount_cents` is never read or stored. The only amount kept is the signed `amount_cents` of the transaction, for context | The amount the administrator entered, checked against the payment |
| Changes the payment status | Never. The last verified status is kept | Yes, `PAID` to `PARTIALLY_REFUNDED` to `REFUNDED`, by the recorded total |
| Counted in dashboard figures | Never | Yes, subtracted from net collected |

Why: Paymob's refund callback carries a `refunded_amount_cents` field that is not covered by the HMAC. An attacker who can replay or reshape a callback could otherwise move money figures. Nexora therefore treats the callback only as a signal that a human should look.

## 3. Reconciliation case lifecycle

```
OPEN ──start review──▶ UNDER_REVIEW ──resolve──▶ RESOLVED
  │                         │
  └────────dismiss──────────┴────────────────▶ DISMISSED
```

`RESOLVED` and `DISMISSED` are terminal. A closed case can never be reopened or edited.

Reasons (`ReconciliationReason`): `UNKNOWN_PAYMENT`, `REFUND_REPORTED`, `INTEGRATION_MISMATCH`, `CHILD_TRANSACTION`, `TRANSITION_NOT_ALLOWED`, `ALREADY_COLLECTED`, `SECOND_COLLECTION`, `SECOND_COLLECTION_RACE`, `AMOUNT_MISMATCH`, `CURRENCY_MISMATCH`.

Rules enforced in code and by tests:

- **Resolve** requires a closing note (at least 10 characters), the "I reviewed this in the Paymob dashboard" confirmation, and, for a `REFUND_REPORTED` case, at least one verified refund record linked to that case.
- **Dismiss** requires the note and an explicit confirmation that the Paymob dashboard shows no refund, and is refused if any refund record is linked to the case.
- Every transition runs in one transaction that locks the case row, re-checks the administrator's role in the database and writes an `AdminAuditEvent`.
- **Manual link.** A case with no payment can be linked by an administrator to one payment, with an explanation and a confirmation. The case must be open or in review and not yet linked; the payment's provider must equal the case's provider, and if the payment has a provider payment id it must equal the case's. The link is flagged (`linkedManually`, `linkedBy`, `linkedAt`, `linkNote`) so it can never be confused with an automatic, authenticated correlation. A linked case cannot be re-linked.

### Where cases come from

| Situation | Reason | Linked to a payment automatically? |
|---|---|---|
| Signed callback for a provider payment id Nexora never created | `UNKNOWN_PAYMENT` | No |
| Signed callback from another Paymob integration (checked after the HMAC) | `INTEGRATION_MISMATCH` | No |
| Signed refund/void/capture child transaction | `CHILD_TRANSACTION` | Yes, by exact authenticated provider payment id only |
| Signed refund report on a payment | `REFUND_REPORTED` | Yes, by authenticated provider payment id |
| Status change the transition table forbids on a money status | `TRANSITION_NOT_ALLOWED` | Yes |
| A second collection for an order already collected (PAID, PARTIALLY_REFUNDED or REFUNDED) | `ALREADY_COLLECTED` / `SECOND_COLLECTION` / `SECOND_COLLECTION_RACE` | Yes |
| Amount or currency differs from the persisted payment | `AMOUNT_MISMATCH` / `CURRENCY_MISMATCH` | Yes |

Never creates a case: an unauthenticated request (bad or missing HMAC), a non-transaction callback type (`TOKEN` and similar, which is acknowledged and ignored before authentication), a malformed body. These are rejected or ignored exactly as in Phase 5.1 and store nothing.

### What a case stores

Identifiers and facts only: provider, reason, status, event type and status, provider payment id, provider event id, the linked payment id (if any), the payment status at capture, the signed amount and currency (only when the currency is a valid three-letter code), and the review/resolution fields. It never stores the raw callback body, the HMAC, any secret, card data, full addresses or customer contact details. Audit metadata passes through `sanitizeAuditMetadata`, which drops keys that look like secrets, payloads, addresses, phones, emails or card data.

### Idempotency

Each case has a unique `dedupeKey = provider:reason:providerEventId`. Writes use `createMany` with `skipDuplicates` (`INSERT ... ON CONFLICT DO NOTHING`), so Paymob redelivering the same callback, or four deliveries racing, produce exactly one case. The Phase 5.1 `PaymentEvent` idempotency is unchanged.

If persisting a case fails, the webhook answers a retryable 500 so Paymob redelivers; the case is not silently lost. This is a deliberate Phase 6 change to one Phase 5.1 expectation (see section 9).

## 4. Refund-recording workflow

1. The administrator confirms in the Paymob dashboard that a refund exists, and notes the amount and (optionally) Paymob's refund reference and date.
2. In Nexora, open the payment (`/admin/payments/<id>`) or the case (`/admin/payments/reconciliation/<id>`) and click **Start recording a refund**. The server opens a *refund operation* (section 12.1) and the form appears: amount, currency, optional reference and date, how it was verified (at least 10 characters), and the "I verified this refund in the Paymob dashboard" confirmation.
3. The Server Action authorizes first, validates with Zod, then runs one transaction that:
   - re-checks the administrator's role in the database (`SELECT role ... FOR SHARE`),
   - locks the Payment row (`SELECT ... FOR UPDATE`),
   - replays safely: the same operation with the same content returns "already recorded"; the same operation with different content is refused,
   - requires that the operation exists, belongs to this payment and has not been used yet,
   - sums the refunds already recorded and checks the new one against the remaining amount,
   - rejects a duplicate Paymob refund reference,
   - inserts the `PaymentRefundRecord`, marks the operation consumed, updates the payment status, links and advances the case if one was supplied,
   - writes `payment.refund_recorded` (and `payment.status_changed_by_refund` when the status moved) audit events.
   If any statement fails, including the audit insert, the whole transaction rolls back and the operation stays open.

### Invariants

- A refund is accepted only for a `PAYMOB` payment in `PAID` or `PARTIALLY_REFUNDED`. Never for `PENDING`, `AUTHORIZED`, `FAILED`, `CANCELLED`, `REFUNDED`, COD or unknown payments.
- Amounts are integer cents, positive, at most two decimals. The refund currency must equal the payment currency.
- The sum of recorded refunds can never exceed the payment amount (checked under the row lock, so concurrent requests cannot both pass).
- The payment becomes `REFUNDED` only when the recorded total equals the payment amount exactly; any lesser total is `PARTIALLY_REFUNDED`. Multiple legitimate partial refunds are supported.
- Refund records are append-only. There is no update or delete path; a mistake is corrected by a new, audited process decided by the owner (see section 8).
- Database `CHECK` constraints back the rules: positive amount, non-blank reason, three-letter currency, non-blank reference, and the review/resolution/manual-link/amount-currency consistency rules on cases. Since Phase 6.1 the "non-blank" rules also reject `NULL` and notes made only of tabs or line breaks (section 12.2).
- A delayed `PAID` callback can never move a `REFUNDED` or `PARTIALLY_REFUNDED` payment back to `PAID`, including when it is processed at the same instant as the refund (Phase 6.1 closes a race here, section 12.4).

## 5. Manual external reconciliation procedure

For the operator:

1. Open **Admin > Payments > Reconciliation**. The default list shows open and in-review cases.
2. Open a case. Read the facts: reason, provider ids, the status the payment had, and any signed amount.
3. Click **Start review**.
4. Open the transaction in the Paymob dashboard using the provider payment id or event id shown.
5. Decide:
   - **A refund exists in Paymob and Nexora has no record.** Record the refund (amount, reference, how you verified it) from the case. Then **Resolve** the case.
   - **Paymob shows no refund.** **Dismiss** the case, confirming that the dashboard shows no refund, with a note.
   - **The case is not linked to a payment** and you can identify the right payment from Paymob data: use **Link to a payment**, explain how you verified it, then continue as above.
   - **Anything else** (a second collection, an amount or currency mismatch, an unknown payment): investigate in Paymob; if money must be returned, refund it in the Paymob dashboard first, then record it here. Resolve or dismiss with a note that says what you did.
6. Nothing here moves money. Refunding a customer is done in Paymob; Nexora only records that it happened.

## 6. Data model and migration

Migration: `prisma/migrations/20261213090000_payment_reconciliation_and_refunds/migration.sql`. It is **additive only**: two enums, two tables, indexes, foreign keys, `CHECK` constraints and one idempotent backfill. It does not alter or drop any existing table or column, and the 16 earlier migrations are unchanged. Phase 6.1 adds two further additive migrations (section 12.5); the Phase 6 migration file itself is untouched.

- `PaymentReconciliationCase`: see section 3. Foreign keys to `Payment` and `User` are `ON DELETE RESTRICT`.
- `PaymentRefundRecord`: `paymentId`, `provider`, `amount Decimal(12,2)`, `currency`, optional `providerRefundReference` and `externalRefundedAt`, `reason`, `idempotencyKey` (unique), `recordedById`, optional `reconciliationCaseId`, `createdAt`. `@@unique([provider, providerRefundReference])`. Restrict foreign keys.
- **Backfill.** Existing `PaymentEvent` rows whose `providerEventId` ends in `:REFUND_REPORTED` (recorded by Phase 5.1) are copied into cases with `INSERT ... SELECT ... ON CONFLICT ("dedupeKey") DO NOTHING`, so re-running the migration statement is safe and no amount is invented.
- **Retention.** Cases and refund records are financial records: no automatic deletion, and foreign keys use Restrict so a payment or user with this history cannot be hard-deleted.
- **Concurrency.** Row locks (`FOR UPDATE` on the Payment and on the case, `FOR SHARE` on the acting administrator's User row) plus unique indexes (`dedupeKey`, `idempotencyKey`, `(provider, providerRefundReference)`).
- **Rollback.** Because it is additive, application rollback needs no schema change: the previous application version ignores the new tables. To remove the schema, drop `PaymentRefundRecord` and then `PaymentReconciliationCase`, then the two enums, and delete the migration row from `_prisma_migrations`. Do this only before any refund has been recorded, and never in production once financial records exist; take a backup first.

## 7. Phase 5.1 protections that remain in force

Unsigned `refunded_amount_cents` never decides an amount or full/partial status; unsigned `merchant_order_id` never selects a Payment; payments are correlated by the authenticated provider id; `integration_id` is checked after HMAC verification; unknown callbacks mutate nothing; refund reports keep the last verified status; duplicate callbacks stay idempotent; concurrent double collection stays prevented (`Payment_order_single_paid_collection`); an already collected order cannot collect a second payment; cancelled attempts cannot be retried by forged Server Action calls; a missing return reference never displays a guessed order; Phase 4F replay protections and COD behavior are intact. `tests/integration/phase51-preservation-db.test.ts` names and proves each of the 13.

## 8. Known limitations

- **Corrections.** Refund records are append-only and there is no reversal workflow. A wrongly recorded refund needs an owner-decided, audited correction procedure. Phase 6.1 only *proposes* one (section 12.6); it implements nothing.
- **System-created cases have no audit event.** `AdminAuditEvent` requires an acting administrator, and a callback has none. The case row itself (`createdAt`, identifiers) is the record. Every administrator action on a case is audited.
- **Refund reports on the parent transaction collapse.** See section 12.3 for the precise analysis; short version: two partial-refund callbacks that carry the same signed content cannot be told apart from a redelivery, so they share one event and one case. Administrators can still record every independently verified refund.
- **Possible noise.** A delayed duplicate `PAID` callback arriving after a refund was recorded opens a `SECOND_COLLECTION` / `TRANSITION_NOT_ALLOWED` case. This is conservative: it costs a dismissal, never money.
- **Single administrator role.** There is one `ADMIN` role. Finer permissions (for example, who may record refunds) would extend `lib/admin/authz.ts`, the one place authorization is decided.
- **Provider scope.** Refund recording is for Paymob online payments. COD refunds and Stripe are out of scope.
- **No notification.** Customers are not told about a recorded refund (Phase 7). Support tooling is Phase 8.

## 9. Changes to earlier expectations (and why)

Phase 6 changed these existing tests, keeping each security intent:

1. `tests/payment-webhook-route.test.ts`: "an authenticated child transaction is acknowledged with 200 without reaching the database" became "...is never applied; if its reconciliation case cannot be stored the answer is a retryable 500". An authenticated child transaction now has to be stored as a case, which needs the database. The unit test has no database, so it now asserts the retryable 500 and no leaked data. The success path (200, `{ accepted: true, result: "ignored" }`, one case stored, payment untouched) is covered against PostgreSQL in `tests/integration/reconciliation-db.test.ts` and the unchanged Phase 5.1 test `D. child transactions are not applied, and are reported for reconciliation`.
2. `tests/checkout-4e-guards.test.ts`, `tests/integration/address-migration-db.test.ts`, `tests/integration/address-rollout-db.test.ts`: each asserted "Phase 4D is the newest migration". They now assert the exact list of migrations after Phase 4D (Phase 6 and the two Phase 6.1 migrations), so any other new migration still fails them.
3. Phase 6.1 also changed test support code: `tests/integration/paymob-db.test.ts` and `paymob-integrity-db.test.ts` now delete reconciliation cases, refund records and refund operations that reference their payments in their cleanup hooks, and `tests/seed-admin.test.ts` imports the pure `lib/dev-admin-seed` helper instead of the seed script (section 12.7).

## 10. Phase 5.1 sandbox assumptions that are still unverified

Phase 6 was tested with signed, simulated callbacks. None of the following has been confirmed against a real Paymob sandbox, and none is claimed:

- the exact shape and field names of Paymob's refund, void and capture callbacks (`has_parent_transaction`, `is_refunded`, `refunded_amount_cents`),
- that a Paymob refund always arrives as a child transaction,
- that `integration_id` is present and numeric in every callback,
- redelivery timing and ordering (a `PAID` arriving after a refund),
- that the dashboard shows the refund reference format Nexora accepts (`A-Za-z0-9 . _ : / -`),
- whether every refund, void or capture produces its own callback, how often Paymob retries a callback, and what exactly `has_parent_transaction` and `parent_transaction` mean in each case (the official pages do not say; see section 12.3).

A simulated callback in a test is not a real Paymob transaction. Run the sandbox checks in [release-checklist.md](release-checklist.md) before any production use.

## 11. Phase 7 and Phase 8 dependencies

- **Phase 7 (notifications):** may subscribe to `payment.refund_recorded` audit events or the refund record to tell a customer a refund was recorded. Phase 6 sends nothing.
- **Phase 8 (support):** may link a support conversation to a case or refund record. Phase 6 adds no support coupling.
- A future **granular RBAC** would replace the single check in `lib/admin/authz.ts` and the per-action role assertion; nothing else needs to change.
- A future **Paymob refund execution** feature would be a separate, owner-approved phase: it must keep the verified-record model (execute, then record only on an authenticated confirmation) and the guards above.

## 12. Phase 6.1: financial integrity hardening

Phase 6.1 corrects five defects found in review of Phase 6. It changes no Phase 5.1 behaviour except where the new deterministic concurrency test required it (12.4).

### 12.1 Refund operations (finding A: duplicate refund on reload)

**Defect.** The payment and case pages created a new random idempotency key every time they rendered. After a successful save the page re-rendered a still-filled form with a fresh key, so a reload and resubmit recorded the same external refund twice whenever the optional Paymob reference was empty. (Reproduced on unchanged Phase 6 code: two records for one refund.)

**Why a table.** A key derived from the payment and the refund count would still change after success, so the re-rendered form would again carry a key the server had never seen. The identity of "this refund I am recording" has to be issued by the server and survive until it is used. Hence one small table, `PaymentRefundOperation` (`id`, `paymentId`, `openedById`, `openedAt`, `consumedAt`).

**Lifecycle.**

1. *Open.* An administrator clicks **Start recording a refund**. `openRefundOperation` locks the Payment row, checks that it is a `PAYMOB` payment in `PAID` or `PARTIALLY_REFUNDED`, and returns the existing open operation or creates one. A partial unique index allows **at most one open operation per payment** (shared by all administrators and tabs). Opening changes no financial state, so it writes no audit event.
2. *Reload while open.* The page reads the open operation and renders the same form with the same id. Nothing new is created.
3. *Record.* The operation id is submitted as the form's `operationId` and becomes the refund record's `idempotencyKey`. In one transaction the server checks the operation (exists, same payment, not consumed), inserts the record and sets `consumedAt` (an `UPDATE ... WHERE consumedAt IS NULL` whose row count must be 1).
4. *Retry after a network failure.* The same operation id with the same content finds the existing record and answers "already recorded". The same id with different content (amount, currency, reference, external date or case) is refused as an idempotency conflict. The free-text reason is not part of the comparison.
5. *Reload after success.* The operation is consumed, so no form is offered. Starting another refund requires an explicit new **Start recording a refund**, which creates a new operation. A reload never creates one.
6. *Genuinely new partial refund.* Explicitly start a new operation; it is recorded like any other, subject to the remaining amount and the duplicate-reference rule.
7. *Stale tab.* A form from a consumed or never-issued operation is refused with `OPERATION_NOT_OPEN`. A client-generated id is never authorization: the id must already exist in the database for this payment.

Legacy Phase 6 records (random keys, no operation row) still retry correctly through the "existing record by key" branch. Refund-recording checks keep their Phase 6 priorities (provider, reference, amount, status), then operation, then case. Amount-only deduplication is **not** used, and the optional provider reference is not needed for idempotency.

### 12.2 Note checks (finding B)

**Defect.** `PaymentReconciliationCase_resolution_check` and `_manual_link_check` used `char_length(btrim(note)) > 0` on nullable columns. A `CHECK` that evaluates to `NULL` passes, so a resolved case with a `NULL` note, or a manual link with a `NULL` link note, was accepted by PostgreSQL. In addition `btrim` removes only spaces, so tab/newline-only notes passed. Both were reproduced.

**Fix.** New migration `20261215091000_reconciliation_note_checks`: the checks now require `IS NOT NULL` and `note ~ '[^[:space:]]'`. The same whitespace rule was applied to `PaymentRefundRecord_reason_not_blank_check` and `_reference_not_blank_check`. The migration first counts rows that would violate the stricter rules and, if there are any, stops with a message saying how many must be fixed by hand; it never rewrites financial data. Valid rows are preserved. Zod validation is unchanged. Direct SQL tests cover `NULL`, blank, tab and newline notes, and the legitimate review, resolve, dismiss and link paths still work.

### 12.3 Paymob refund event identity (finding C)

Verified from Paymob's official documentation:

- The transaction callback page describes `refunded_amount_cents` as the total refunded, and says a transaction can have more than one partial refund.
- The refund-transaction page says callbacks for the **parent** transaction carry `is_refunded: true`, and the refund's own callback carries the parent's id in `parent_transaction`.
- The HMAC page lists the signed fields. `refunded_amount_cents`, `parent_transaction` and `merchant_order_id` are **not** among them.

Resulting behaviour (unchanged, now covered by `paymob-refund-identity-db.test.ts`):

- A parent-transaction callback with the refund flag gets the event identity `transaction:<id>:REFUND_REPORTED`. Two partial-refund callbacks for the same parent carry the same signed content, so they are indistinguishable from a redelivery and share **one** event and **one** case. Nexora does not invent a distinguishing identity from unsigned fields.
- A callback for a child transaction (`has_parent_transaction: true`) uses its own signed transaction id (`transaction:<child id>`), so distinct children produce distinct cases. It is correlated only through the authenticated `order.id`.
- Therefore Nexora does **not** claim that every partial refund callback produces its own case. Administrators verify refunds in the Paymob dashboard and may record any number of independently verified refunds regardless of how many cases exist.

Not stated by the documentation and therefore unverified until a real sandbox run: whether each refund, void or capture produces its own callback, retry behaviour, and the exact meaning of the parent/child flags in each case (see section 10). Real sandbox evidence remains external to this repository.

### 12.4 Refund versus callback race (finding D)

**Defect.** `processVerifiedPaymentEvent` read the Payment without a lock and wrote `status = event.status` unconditionally. A `PAID` callback that read the payment before a refund committed could overwrite `PARTIALLY_REFUNDED` with `PAID` afterwards, leaving a ledger with a refund and a payment that said it had none. Reproduced deterministically.

**Fix.** After locating the payment, the processor takes `SELECT ... FOR UPDATE` on the Payment row (the same lock refund recording takes), re-reads the row, decides from the fresh state, and guards the final write with `where: { id, status: <status it decided from> }`. Lock order is always Payment first. Event idempotency, the single-paid-collection constraint and the Phase 6 rule "a `PAID` event for a payment that is already `PAID` is a second collection" are unchanged.

**Test method** (`refund-webhook-race-db.test.ts`, 5 tests): the admin side holds an open transaction at a gate; the real webhook route is called; the test waits until the webhook is blocked on the lock (via `pg_stat_activity`) or has settled; then the gate is released. No sleeps decide the outcome.

### 12.5 Schema and migrations

- `20261215090000_refund_recording_operations`: table `PaymentRefundOperation`, partial unique index `PaymentRefundOperation_one_open_per_payment` on `(paymentId) WHERE consumedAt IS NULL`, `CHECK (consumedAt IS NULL OR consumedAt >= openedAt)`, restrict foreign keys to `Payment` and `User`.
- `20261215091000_reconciliation_note_checks`: see 12.2.
- Both are additive and leave the Phase 6 migration untouched. Retention: operations are financial workflow records and are kept (restrict foreign keys). Rollback: the previous application ignores the new table; to remove it, drop `PaymentRefundOperation`; the stricter checks can be replaced by the Phase 6 definitions. Do this only before any refund has been recorded through the new flow.
- `prisma migrate diff` could not be run in this environment (the schema engine cannot be downloaded). Schema parity was checked with a custom checker and a `pg_dump -s` comparison of a fresh replay; these are substitutes, not equivalents.

### 12.6 Proposed correction of a mistaken refund record (not implemented)

Refund records stay append-only. If the owner wants a correction path, the safest shape is a **separate, auditable compensating record**: a new table (for example `PaymentRefundCorrection`) that points at the original `PaymentRefundRecord`, carries a positive amount to reverse, a mandatory reason, the acting administrator and a same-transaction audit event. The payment's net refunded amount would be the sum of records minus the sum of corrections, recalculated under the same Payment row lock, with the status recalculated from that net. The original row is never edited or deleted. This needs owner decisions first (see 12.8), so Phase 6.1 does not build it.

### 12.7 No-database test mode (finding E)

`tests/seed-admin.test.ts` imported the seed script, which connects to the database on import, so the no-database run failed. It now imports the pure `lib/dev-admin-seed` helper and keeps a conditionally skipped check that the script re-exports the same function. Every `skip: !databaseUrl` was replaced by a skip with the explicit reason "TEST_DATABASE_URL is not set (PostgreSQL integration test)". The PostgreSQL tests themselves were not weakened.

### 12.8 Remaining owner decisions

- How a mistaken refund record should be corrected (12.6).
- Whether recording a refund needs a second approver.
- How long cases, refund records and operations are kept (currently forever).
