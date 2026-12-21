# Paymob integration (Commerce Phase 5, hardened in Phase 5.1)

This document records what the Paymob integration does, what it was verified against, and what is still unproven. It
separates three kinds of evidence, and nothing here claims more than the evidence it names:

- **Official documentation**: read on **2026-12-05** (see "Sources").
- **Automated tests**: real PostgreSQL, the real webhook route and the real provider code, with the Paymob network call
  simulated and callbacks signed by the test itself. This is **not** a Paymob sandbox transaction.
- **Real Paymob sandbox**: **not performed**. No sandbox credentials were available. See "Sandbox evidence still required".

**Phase 5.1 (callback integrity)** corrected three problems found by an independent review of Phase 5, each reproduced first
on the Phase 5 code: a refund was classified full or partial from `refunded_amount_cents`, which Paymob does not sign; an unsigned
`merchant_order_id` could attach an authenticated callback to a payment that never stored its provider id; and the signed
`integration_id` was never compared with Nexora's. See "Which callback fields are trusted".

## Sources

Read in full on 2026-12-05 (the pages carry their own "last updated" dates):

| Page | URL | Page date |
| --- | --- | --- |
| Create Intention | https://developers.paymob.com/paymob-docs/developers/intention-apis/create-intention | 2026-10-15 |
| HMAC Transaction Callback | https://developers.paymob.com/paymob-docs/developers/webhook-callbacks-and-hmac/hmac/hmac-transaction-callback | 2026-06-01 |
| Transaction callbacks | https://developers.paymob.com/paymob-docs/manage-callback/transaction-callbacks | 2026-06-01 |

The *Transaction callbacks* page was read again on **2026-12-07** for Phase 5.1 (callback field list, HMAC coverage, "after any
action on the payment"); the HMAC page's field list is the one pinned by a test. Seen only as search-result excerpts (not relied on for any behavior): the Update Intention and Unified Checkout
redirection pages under `developers.paymob.com`. How a refund, void or capture appears in a callback is **not** stated by
the pages above beyond the documented fields; the behavior implemented for it (below) follows those field definitions and
is flagged as unverified until observed in a sandbox.

## Request contract (verified against the Create Intention page)

| Item | Nexora | Source of the value |
| --- | --- | --- |
| Endpoint | `POST {PAYMOB_BASE_URL}/v1/intention/` | fixed |
| Authentication | `Authorization: Token <PAYMOB_SECRET_KEY>`, `Content-Type: application/json` | server-only environment |
| `amount` | integer cents of the **persisted** order total (`moneyToCents`) | `Order.totalPrice` |
| `currency` | `EGP` only; any other currency throws before a request is built | `Order.currency` |
| `payment_methods` | `[PAYMOB_INTEGRATION_ID]` (integer) | server-only environment |
| `items` | one item whose amount equals `amount` (Paymob requires the items to add up) | persisted order |
| `billing_data` | first/last name, email, phone, address, city, postal code, country | order snapshot + account email |
| `special_reference` | the public order number `NX-XXXXXXXXXXXX`; Paymob returns it as `merchant_order_id` in callbacks | order |
| `extras.idempotency_key` | the per-attempt key, for correlation | payment attempt |
| Response used | `client_secret` and `intention_order_id` (required; see below) | Paymob |
| Hosted checkout | `{base}/unifiedcheckout/?publicKey=<PAYMOB_PUBLIC_KEY>&clientSecret=<client_secret>` | built server-side |
| Timeout | 10 s (`PAYMOB_REQUEST_TIMEOUT_MS`), then the attempt is marked failed and can be retried | provider |

Never sent to Paymob: delivery notes, the secret key, the HMAC secret, any client-supplied amount, discount, shipping fee
or currency (all are recomputed server-side at checkout). `billing_data.country` is normalized for the payload only:
"Egypt", "EG" (any case) and the Arabic "مصر" become `EG`, ignoring surrounding whitespace and invisible direction marks;
every other value is passed through exactly as stored (see `docs/checkout-address-fields.md`).

**Why `intention_order_id` is mandatory.** It is the Paymob *order id* that every later callback carries as `order.id`.
The intention `id` is a different identifier and cannot be matched to a callback, so the provider no longer accepts it as
a substitute (it previously did, which would have produced a payment that could never be confirmed).

## Callback contract

Nexora uses Paymob's *Transaction processed callback* (a signed `POST` with JSON, the HMAC in the `hmac` query parameter).
Paymob's documentation states it is sent when a transaction succeeds or is declined. **An abandoned checkout therefore
produces no callback**: the payment stays `PENDING`.

1. **Size and type.** `Content-Type` must be `application/json` (415 otherwise). The body is read as a stream and cut off
   at 256 KiB, whether or not `Content-Length` is present or honest (413).
2. **Non-transaction types.** A callback whose `type` is not `TRANSACTION` (for example a saved-card `TOKEN`) is
   acknowledged with `200 {"result":"ignored"}` and applied to nothing, so Paymob does not keep retrying it.
3. **Authentication (before any database access).** The body is parsed, validated against the processed-transaction
   schema, and its HMAC is checked: the 20 documented fields, in the documented (lexicographic) order, SHA-512, compared
   in constant time. A missing, malformed, wrong or modified signature, a malformed or empty body, or a payload that
   violates the schema is `400` with a generic body. The canonical-string construction is tested against the sample
   published on the HMAC page.
4. **Integration (after authentication, Phase 5.1).** The signed `integration_id` must equal `PAYMOB_INTEGRATION_ID`.
   A validly signed callback for another integration of the same Paymob account is acknowledged as `ignored` (HTTP 200),
   changes nothing, and is logged as an error-level reconciliation item with identifiers only (reason `integration_mismatch`).
   It is acknowledged rather than rejected because it is a genuine Paymob callback that simply is not Nexora's; a
   *misconfigured* integration id would look the same, which is why it is logged at error level.
5. **Child transactions.** An authenticated callback with `has_parent_transaction = true` (a refund, void or capture of
   an earlier transaction) is not a new collection and is acknowledged as `ignored`. It changes nothing, and (Phase 5.1) is
   logged as an error-level reconciliation item (reason `child_transaction`, identifiers only), because Nexora cannot tell
   from authenticated data which kind of action it was and it means money may have moved outside Nexora.
6. **Application (one database transaction).** Only now are the payment and order read, correlated and updated. A failure
   here answers **500**, so a genuine payment confirmation is redeliverable instead of being treated as a rejected callback.

### Correlation, idempotency and state rules

- A payment is found **only** by `order.id` = stored `providerPaymentId`, which Paymob signs. There is no fallback to
  `merchant_order_id`, `special_reference` or any other reference (Phase 5.1): Paymob does not sign them, so whoever
  delivers a request could change them without breaking the signature. An authenticated callback that matches no stored
  payment (for example an attempt that never stored its provider id) is not applied; it is reported as
  `unknown_payment` for reconciliation and a person attaches it. The unsigned reference is not even logged.
- Idempotency is the unique `(provider, providerEventId)` pair, where the event id is `transaction:<id>:<status>`.
- The callback's `amount_cents` and `currency` must equal the **persisted** payment amount and currency to apply a
  `PAID` or `AUTHORIZED` event; the client-visible redirect carries no weight.

| Authenticated Paymob report | Payment | Order |
| --- | --- | --- |
| success, not pending, not an uncaptured authorization | `PAID` (`paidAt` set once) | `PENDING` → `CONFIRMED` |
| success with `is_auth` and no `is_capture` | `AUTHORIZED` | unchanged |
| pending | `PENDING` | unchanged |
| failure / `error_occured` | `FAILED` (order stays payable) | unchanged |
| `is_voided` | `CANCELLED` (only from a state that allows it) | unchanged |
| `is_refunded` (any `refunded_amount_cents`) | **unchanged**: the last verified status is kept; a refund report is recorded once as a `PaymentEvent` and flagged `refund_reported` | unchanged |

A late success on a `FAILED` attempt is applied if nothing else was collected for the order.

### Authenticated events that are NOT applied (never silent)

| Reason (log field `reason`) | Meaning | Recorded as a `PaymentEvent`? |
| --- | --- | --- |
| `unknown_payment` | no stored payment has this signed Paymob order id | no (nothing to attach it to) |
| `refund_reported` | the signed `is_refunded` flag says some refund happened; the amount is unsigned and unknown | yes, once (`transaction:<id>:REFUND_REPORTED`) |
| `integration_mismatch` | validly signed, but for another Paymob integration | no |
| `child_transaction` | validly signed refund/void/capture child of an earlier transaction | no |
| `amount_mismatch`, `currency_mismatch` | a signed `PAID`/`AUTHORIZED` for a different amount or currency | yes, for `PAID` |
| `transition_not_allowed` | e.g. a `PAID` callback for a payment that was cancelled mid-checkout | yes, for `PAID` |
| `already_collected` | a second attempt on the same order was paid first | yes |
| `second_collection` | a different successful transaction on an already-paid payment | yes |
| `second_collection_race` | two collections raced; the database index rejected one | no (rolled back) |

Every money-bearing case (and every `integration_mismatch` and `child_transaction`) is logged at **error** level as `commerce.payment.reconciliation_required` with identifiers only
(payment, order, provider order id, event id, statuses). **These mean a customer may have been charged for something
Nexora did not record; an operator must reconcile and refund through Paymob.** Nexora never attaches a payload, card
data, a signature or a secret to a log line.

## Hosted checkout and return flow

1. Checkout commits the order, its stock deduction and a `PENDING` attempt in one database transaction.
2. Only afterwards is Paymob called (never inside the transaction). A failed call marks the attempt `FAILED`, creates no
   second order and deducts no stock again; the checkout form shows its curated error, and re-submitting the same checkout
   key resolves to the saved order, which offers **Retry** (a new attempt, a new provider order id).
3. The customer pays on Paymob's hosted page and is returned to `/payment/paymob/return`. Paymob's documented redirect
   carries its numeric `order` id (and other fields). The page uses it only to find **the signed-in customer's own** order
   (`Payment.providerPaymentId`, or an `NX-…` reference), then sends them to the order page. It never writes anything. An
   unknown, malformed, repeated or someone else's reference, **or no reference at all** (Phase 5.1), goes to the order list,
   never to a guess. Showing "your latest online order" was removed: it could present a different order from the one just
   paid for, Paymob's documented redirect always carries its order id, and the order list is always correct.
4. The order page shows the **persisted** state. While an attempt exists that Paymob has not reported on, it says so and
   offers **Continue to Paymob payment** (the stored hosted-checkout address, shown only if it is an `https:` URL). After a
   failure, or after an initiation that never finished for 5 minutes, it offers **Retry**. A **cancelled** attempt on a
   still-pending order (see "A cancelled payment on a pending order") offers neither: it explains that the store cancelled the
   payment and asks the customer to contact the store.
5. Only the authenticated webhook moves a payment to `PAID`.

## Configuration

Validated at startup by `lib/env.ts`; names are the project's existing ones:

| Variable | When required |
| --- | --- |
| `PAYMENT_PROVIDER` | `COD` (default) or `PAYMOB` |
| `PAYMOB_SECRET_KEY`, `PAYMOB_PUBLIC_KEY`, `PAYMOB_HMAC_SECRET`, `PAYMOB_INTEGRATION_ID` | all required when `PAYMENT_PROVIDER=PAYMOB` |
| `PAYMOB_BASE_URL` | optional (default `https://accept.paymob.com`); must be HTTPS when Paymob is enabled |

A COD-only deployment needs none of them, and its webhook answers `503`. Credentials are read only by `lib/env.ts` and
`lib/payments/index.ts`, never reach a client component, and are never logged. When configuring an environment, confirm that the keys and the integration id belong to the same Paymob mode (test or live); mixing
them was not tested and is part of the sandbox checklist.

**Callback URLs are configured on the Paymob integration, not sent per request.** Nexora does not send
`notification_url` or `redirection_url` in the intention (Paymob supports both per intention; adopting them is a deferred
owner decision). The integration in the Paymob dashboard must therefore point the *processed callback* at
`https://<canonical host>/api/payments/paymob/webhook` and the *response callback* at
`https://<canonical host>/payment/paymob/return`. This is **externally unverified**.

## Refunds

> **Phase 6 update.** Nexora still never executes a refund. Phase 6 adds *bookkeeping only*: an authenticated refund report becomes a
> durable reconciliation case, and an administrator can record a refund they verified in the Paymob dashboard. See
> [`payment-reconciliation.md`](payment-reconciliation.md). Nothing below changed.

Not implemented, by design, and documented as a known limitation for a later owner decision. Nexora never calls a refund,
void or capture endpoint (the only outbound Paymob call is intention creation; this is tested), and
`PaymobProvider.refundPayment` throws.

**Reporting a refund done elsewhere (Phase 5.1).** A refund performed in the Paymob dashboard is *reported* to Nexora only as a
signed `is_refunded` flag. Nexora does **not** change the payment to `REFUNDED` or `PARTIALLY_REFUNDED` from it, because:

- whether the refund was full or partial is carried by `refunded_amount_cents`, which Paymob **does not sign** (any value can be
  substituted under a valid signature, reproduced and tested), and the signed `is_refunded` alone does not say how much;
- no independently authenticated source of the amount is adopted (see below).

So the payment keeps its **last verified status** (normally `PAID`), the report is stored once as an audit `PaymentEvent`, and an
error-level `commerce.payment.reconciliation_required` entry with reason `refund_reported` tells an operator to reconcile it in
Paymob. Nexora therefore never claims a refund (full or partial) is confirmed, and "Nexora executing a refund" and "Nexora
learning that one was done elsewhere" stay distinct: the first is unsupported, the second is a flagged report, not a state change.

The refund statuses still exist and the event processor still honors them, but only when an adapter supplies an **independently
trusted** `REFUNDED` / `PARTIALLY_REFUNDED` event (tested through the processor). The Paymob adapter never does, and a guard
test fails if it ever returns those literals.

**Independent source considered and not adopted.** Paymob documents transaction-inquiry endpoints (by transaction id, and by
order id or reference). They use an authentication token obtained through a separate API-key flow, a credential Nexora does not
hold or validate, and the response attribute lists in the excerpts reviewed show `is_refunded` but no refunded amount. Adding an
outbound dependency that cannot be exercised without a sandbox, to obtain a value that may not be there, was not justified.
Revisit when sandbox evidence exists and the owner decides on refunds.

The webhook never touches inventory, so a provider-side refund does not restore stock; that remains an explicit admin decision.

## A cancelled payment on a pending order

How it arises: an authenticated `is_voided` callback moves an unpaid attempt to `CANCELLED` (allowed from `PENDING`); the admin
cancelling an order cancels the payment and the order together, so that path never leaves the order pending.

Decision: **no self-service retry.** A payment is cancelled only by a merchant-side action, so it is a person's decision (for
example a fraud review or a released authorization) rather than a technical failure like `FAILED`. Offering Retry would let the
customer immediately re-attempt something the store just stopped. The order page therefore keeps the order pending, explains
that the store cancelled the payment, and offers no Retry or Continue; an admin decides (cancel the order and restore stock, or
arrange payment another way). No state transition was changed.

**Enforced on the server, not only in the UI.** A probe on the Phase 5 code showed that the order page hid Retry, but a hand-crafted
call to the retry server action (which only checked "pending, online, owned by the caller") still started a new attempt and
called Paymob. Phase 5.1 adds one clause to that action's order lookup, `payments: { none: { status: "CANCELLED" } }`, so an order
that has a cancelled payment is sent back to its order page (which shows the explanation) with no attempt created and no provider
call. Nothing else in the action changed: the Phase 4E/4F SHA-256 pin still holds, because the guard test now hashes the function
with exactly that clause removed and separately requires the clause to appear exactly once. A failed attempt, a stalled
initiation and a replayed key behave as before.

## Which callback fields are trusted

Paymob's HMAC covers exactly these 20 fields: `amount_cents`, `created_at`, `currency`, `error_occured`,
`has_parent_transaction`, `id` (the transaction id), `integration_id`, `is_3d_secure`, `is_auth`, `is_capture`, `is_refunded`,
`is_standalone_payment`, `is_voided`, `order.id`, `owner`, `pending`, `source_data.pan`, `source_data.sub_type`,
`source_data.type`, `success`. Anything else in the body can be changed by whoever delivers the request without invalidating
the signature (tested: changing each unsigned field leaves the signature valid; changing each signed field breaks it).

| Field | Signed? | How Nexora uses it |
| --- | --- | --- |
| `order.id` | yes | the **only** correlation key to a stored payment |
| `id` | yes | transaction id, part of the idempotency key |
| `integration_id` | yes | must equal the configured integration (Phase 5.1) |
| `amount_cents`, `currency` | yes | must equal the persisted payment for `PAID`/`AUTHORIZED` |
| `success`, `pending`, `error_occured`, `is_auth`, `is_capture`, `is_voided`, `is_refunded` | yes | the status decision |
| `has_parent_transaction` | yes | child transactions are not applied |
| `order.merchant_order_id`, `special_reference`, `extras.*` | **no** | **never read** |
| `refunded_amount_cents`, `captured_amount`, `is_captured` | **no** | **never read** |
| `order.amount_cents`, `order.paid_amount_cents` | **no** | **never read** |
| envelope `type` | **no** | can only make Nexora *ignore* a callback (a non-`TRANSACTION` type), never apply one |

A test reads the provider and mapper source and fails if they read any field outside this signed set (apart from `type`).

## What Paymob's documentation says, and what it does not

Sources: the three pages listed under "Sources" (read 2026-12-05) and, for the inquiry endpoints, search excerpts of the
Transaction Inquiry pages (by transaction id; by order id or reference).

| | Item |
| --- | --- |
| **Documented** | The processed callback is sent after a payment **or after any action on it**. |
| | Its body includes `is_refunded`, `refunded_amount_cents` (described as a total, with the possibility of several partial refunds), `is_voided`, `has_parent_transaction`, `parent_transaction`, `order.id` and `order.merchant_order_id`. |
| | The HMAC covers the 20 fields above, and only those. Correlation is by `order.id`. |
| | The response (redirect) callback must not be used to update order status. |
| | Inquiry endpoints exist and authenticate with a token from a separate API-key flow. |
| **Not documented in what was read (unverified)** | How a refund, void or capture is delivered: whether a *child* callback arrives (and with what `success`, amount and `has_parent_transaction`), and whether the *original* transaction is re-sent with `is_refunded = true`. |
| | Whether `is_refunded` is true after a partial refund, and whether `refunded_amount_cents` is always present or accurate. |
| | Whether `merchant_order_id` always equals the `special_reference` sent. |
| | Redelivery behavior after a non-2xx response, and how long an unpaid intention stays payable. |
| | Whether an inquiry response carries a refunded amount. |
| **What the code supports** | Authenticates, then applies only signed fields; reports (never classifies) a refund; ignores-and-flags child transactions and other integrations; refuses unknown payments. |
| **Needs real sandbox evidence** | Every "not documented" row above, by observing real callbacks for a sandbox void, partial refund and full refund (checklist step 9). |

Nothing about how refunds are reported has been verified against real callbacks, and this document does not claim it has.

## Known limitations and deferred decisions

- **Refund execution**: deferred (above).
- **Abandoned or expired hosted checkouts**: Paymob sends no callback, so the payment stays `PENDING` and the stock stays
  reserved until an admin cancels the order. There is no expiry job. How Paymob treats an intention left unpaid (its
  `expiration`) has not been verified, so the **Continue** link may land on an expired Paymob page; the order page then
  has no **Retry** until the attempt fails or the initiation stalls. Deferred (needs sandbox evidence and an owner decision).
- **Double collection** (the customer pays two attempts) is prevented from being *recorded* twice and is flagged for refund,
  but the money is only returned by a manual refund in Paymob.
- **Failed first initiation**: the checkout form shows the error and the empty cart; the customer returns to the order by
  re-submitting the form or from the order list. This is the Phase 4F-tested contract and was deliberately left unchanged.
- **No durable store for unmatched or non-applied callbacks.** An `unknown_payment`, `integration_mismatch`, `child_transaction` or
  `refund_reported`-on-an-unknown-payment event exists only as an error-level log line (a `PaymentEvent` needs a payment to attach
  to). A reconciliation table would be a schema change and is a deferred owner decision; until then logs must be retained and monitored.
- **A refunded order cannot yet be cancelled from the admin screen.** A reported refund leaves the payment `PAID`, and the admin
  cancellation guard refuses to cancel an order whose payment is `PAID` (it must not restore stock for money still held). After a
  person has reconciled the refund in Paymob there is no admin action to record it. Phase 6 (Admin Core) should add an
  authenticated-admin reconciliation action that records a refund with an admin-entered amount; an authenticated administrator is an
  independently trusted source for the amount in a way the unsigned callback field is not. Until then, cancelling such an order needs a
  manual database correction by an operator.
- A second partial refund of the same transaction produces the same `REFUND_REPORTED` event id and is stored once; the `child_transaction`
  log lines (one per delivery) are what show each additional refund action.
- A payment whose attempt never stored its Paymob order id can no longer be confirmed automatically by a callback; a paid customer
  in that rare case is reported as `unknown_payment` and needs manual attachment.
- Paymob's redelivery behavior after a `4xx`/`5xx` is not documented in the pages read; the `500` for a Nexora-side
  failure assumes retries.
- Webhook requests are not rate-limited (authentication is a constant-time HMAC and rejects before any database access).

## Sandbox evidence still required (before Phase 9 sign-off)

Use sandbox credentials and a **test** integration only. Never use production keys or real cards. Record the date, the
Paymob transaction ids and screenshots, and do not paste credentials anywhere.

1. Configure a sandbox environment with `PAYMENT_PROVIDER=PAYMOB`, matching test keys, and set both callback URLs above.
2. Place an online order. Confirm: one order, stock deducted once, a `PENDING` payment with a stored provider order id, and the
   hosted checkout opens. Compare the Paymob order's amount with the order total.
3. Pay with a Paymob **success** test card. Confirm the browser returns to the order page, the webhook arrives, and the order
   becomes `CONFIRMED` / `PAID` exactly once. Capture the callback's `amount_cents`, `currency`, `is_auth`, `is_capture`,
   `has_parent_transaction`, `integration_id` and `order.id` values (to confirm the assumptions in this document) without storing card data.
   Confirm `integration_id` equals the configured `PAYMOB_INTEGRATION_ID`, or every real payment would be flagged `integration_mismatch`.
4. Return to the order page **before** the webhook is processed (if reproducible) and confirm it shows "waiting for Paymob" and
   never "paid".
5. Pay a second order with a **declined** test card. Confirm the attempt becomes `FAILED`, the order stays `PENDING`, and **Retry**
   creates a second attempt on the **same** order with no second stock deduction.
6. Redeliver a successful callback (Paymob dashboard resend, if offered). Confirm `duplicate` and no state change.
7. Send a request to the webhook with an invalid and a missing `hmac` (for example `curl`) and confirm `400` and no state change.
8. Open a hosted checkout and abandon it. Record whether Paymob sends any callback, how long the intention stays payable, and what
   the **Continue** link shows afterwards.
9. In the dashboard, void or refund (partially, then fully) a **sandbox** transaction and record exactly which callbacks arrive,
   with which `has_parent_transaction`, `is_refunded`, `is_voided` and `refunded_amount_cents` values, and whether a child callback and a
   re-sent original both arrive. Confirm each produces the outcome in this document: the payment keeps its status, a `refund_reported` or
   `child_transaction` entry appears, and nothing is classified full or partial. (This verifies the reporting only; Nexora does not execute refunds.)
10. Confirm in production-like logs that no line contains a secret, a signature, card data or a callback body.
11. Void an **unpaid** sandbox transaction and confirm the order page shows the cancelled-payment explanation with no Retry.
12. Return to `/payment/paymob/return` with the query string removed and confirm it lands on the order list.

## Verification map (automated)

| Area | Test file |
| --- | --- |
| Country mapping | `tests/paymob-country.test.ts` |
| Request contract, HMAC vector, status mapping, provider-level callback authentication | `tests/paymob-contract.test.ts` |
| Webhook rejections that precede any database access, 500 on a storage failure, log hygiene | `tests/payment-webhook-route.test.ts` |
| COD-only deployment | `tests/payment-webhook-route-cod.test.ts` |
| Startup configuration | `tests/paymob-config.test.ts` |
| Return reference parsing, order-page controls | `tests/paymob-return-and-view.test.ts` |
| Structural security guards | `tests/paymob-security-guards.test.ts` |
| Order/payment consistency, idempotency, retries, races, amounts, refunds, return flow (PostgreSQL) | `tests/integration/paymob-db.test.ts` |
| Phase 5.1: signed vs unsigned fields, refund trust boundary, integration id, child transactions (no database) | `tests/paymob-callback-integrity.test.ts` |
| Phase 5.1: refund-amount tampering, merchant-reference tampering, cross-customer isolation, integration mismatch, child transactions, no-reference return, cancelled payment (PostgreSQL) | `tests/integration/paymob-integrity-db.test.ts` |
