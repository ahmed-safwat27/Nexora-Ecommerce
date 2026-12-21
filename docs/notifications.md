# Notifications (Phase 7)

In-app, bilingual (English / Arabic, LTR / RTL) notifications for **customers** and **administrators**, created only from
verified server-side commerce events. This document is the reference for the design, the security boundaries, the failure
behaviour, retention, and what is deliberately **not** built. The delivery report is `CHECKPOINT_PHASE7.md`.

Contents: 1 Scope · 2 Baseline audit matrix · 3 Architecture · 4 Event catalogue · 5 Identity, idempotency, transactions ·
6 Failure and retry · 7 Audience separation and authorization · 8 Reading, read state, performance · 9 Localization and UI ·
10 Preferences · 11 Delivery channels · 12 Retention · 13 Database changes and rollback · 14 Tests and verification ·
15 Extension points (Phase 8, Track B) · 16 Owner decisions · 17 Limits

## 1. Scope

Implemented: customer and administrator in-app notification centers, a header bell per audience, notifications for order,
payment, refund, cash collection, stock and payment-reconciliation events, one customer preference, a retention policy with a
manual purge command.

Not implemented (and not claimed): email, SMS, push, WhatsApp or any third-party provider, browser push, WebSockets/SSE,
queues, Redis, an active scheduler, AI-written notification text, account/security notifications (no password-change or
email-change feature exists), notification deletion by users.

## 2. Baseline audit matrix (before Phase 7)

| Area | Baseline state | Phase 7 |
| --- | --- | --- |
| Notification model | `Notification`, orderId required, enum with one value (`NEW_ORDER`), unique `(userId, orderId, type)` | Generalised: audience, resource, stable `dedupeKey`, structured `params`; 11 types; legacy rows migrated and preserved |
| Service | none (inline `createMany` in checkout, pure builder in `lib/notifications.ts`) | Central service (`lib/notifications/service.ts`) + typed definitions + event hooks |
| Customer notifications | none | Order, payment, refund, COD; bell, page, preferences |
| Admin notifications | `NEW_ORDER` only, 30 s full-list poll | `NEW_ORDER`, stock, reconciliation; bounded unread-count poll, keyset list |
| Triggers | checkout only | checkout, admin status change, COD collection, payment webhook processor, refund recording, reconciliation case, inventory (checkout, manual adjust, product editor) |
| Read / unread | per-row `isRead`, mark-read and mark-all for admins | same semantics for both audiences, scoped by `(userId, audience)` in the `WHERE` |
| Duplicate prevention | unique `(userId, orderId, type)` | unique `(userId, dedupeKey)` with a server-derived identity per business event |
| Preferences | none | one optional category (`orderUpdates`); essential notices cannot be disabled |
| Localization | English literals | structured `params` rendered per viewer locale; English snapshot only as a fallback |
| Retention | none (grows forever) | defined policy + dry-run-by-default purge command; **not scheduled** |
| Delivery channels | in-app only | in-app only (unchanged) |
| Low-stock threshold | none | `LOW_STOCK_THRESHOLD = 5`, alert on crossing only |

## 3. Architecture

```
business transaction (checkout / admin action / webhook processor / refund recording)
  └─ lib/notifications/events.ts   notifyOrderPlaced, notifyPaymentApplied, notifyRefundRecorded, …   (decides WHETHER)
       └─ lib/notifications/definitions.ts   typed event → validated draft + stable dedupeKey          (decides WHAT)
            └─ lib/notifications/service.ts   emitNotifications: preferences, createMany skipDuplicates  (decides HOW)
                 └─ Notification  UNIQUE(userId, dedupeKey) + CHECK constraints                         (enforces)
read side:  routes /api/notifications*, /api/admin/notifications*  →  lib/notifications/http.ts → service.listNotifications
write side: lib/actions/customer-notification.actions.ts, lib/actions/notification.actions.ts → action-core.ts → service
UI:         lib/hooks/use-notification-feed.ts, components/notifications/*, pages under /account and /admin
```

* Only the notification library writes `Notification` rows; a source-scan test fails if any other file calls
  `notification.create*/update*/delete*` or the emit functions.
* Emission runs **inside the business transaction** with the same transaction client. There is no outbox and no
  fire-and-forget promise (section 6).
* The service re-validates every draft (UUIDs, strict per-type parameter schemas, money format, size) and the database
  re-checks the invariants with `CHECK` constraints, so a bug in a caller cannot store an inconsistent row.

## 4. Event catalogue

| Type | Audience | Trigger (single code path) | Essential? | Link |
| --- | --- | --- | --- | --- |
| `ORDER_PLACED` | customer | checkout transaction commit (`createOrder`) | optional | `/order/<id>` |
| `ORDER_STATUS_CHANGED` | customer | admin status change that wins the status claim (`updateOrderStatusAction`); not for the same status twice | optional, **cancellation is essential** | `/order/<id>` |
| `PAYMENT_CONFIRMED` | customer | verified PAID callback applied by the event processor (`lib/payments/events.ts`); folds in the PENDING→CONFIRMED transition (`orderConfirmed`) | essential | `/order/<id>` |
| `PAYMENT_FAILED` | customer | verified FAILED callback while the order is still PENDING | essential | `/order/<id>` |
| `PAYMENT_CANCELLED` | customer | verified CANCELLED (voided) callback while the order is still PENDING | essential | `/order/<id>` |
| `COD_COLLECTED` | customer | administrator marks cash collected (`markCodCollectedAction`), amount from the persisted payment | essential | `/order/<id>` |
| `REFUND_RECORDED` | customer | an administrator-recorded, **persisted** refund record (`recorded-refunds.ts`), amount from the record | essential | `/order/<id>` |
| `NEW_ORDER` | admin | checkout transaction commit | essential | `/admin/orders/<id>` |
| `LOW_STOCK` | admin | a stock change **crosses** from above 5 to 1–5 (ACTIVE variant of an ACTIVE product) | essential | `/admin/inventory?q=<sku>` |
| `OUT_OF_STOCK` | admin | a stock change reaches 0 from above 0 | essential | `/admin/inventory?q=<sku>` |
| `RECONCILIATION_REQUIRED` | admin | a new OPEN reconciliation case (or a redelivery within 24 h of one) | essential | `/admin/payments/reconciliation/<id>` |
| `SUPPORT_MESSAGE_RECEIVED` | admin (every administrator) | a persisted customer support message (Phase 8); params `{category, isNew}`; identity `support:<messageId>:received` | essential | `/admin/support/<id>` |
| `SUPPORT_REPLY_RECEIVED` | customer | a persisted administrator reply (Phase 8); no params; identity `support:<messageId>:reply` | essential | `/account/support/<id>` |
| `SUPPORT_STATUS_CHANGED` | customer | an audited administrator status change to OPEN, RESOLVED or CLOSED (Phase 8); params `{status}`; identity `support:<auditEventId>:status` | essential | `/account/support/<id>` |

Deliberate non-events (each is tested):

* `REFUND_REPORTED` is **not** a verified refund. The customer is told nothing, and the alert for administrators carries the
  reason only, **never an amount** (the provider field is unsigned). Only a persisted refund record produces a customer
  notification with an amount.
* A delayed PAID callback after a verified refund creates no customer notification (the payment stays REFUNDED and a
  reconciliation case is opened).
* Nothing payment-related is sent for a CANCELLED order; failed/cancelled attempts notify only while the order is PENDING.
* No notification for payment-initialisation failures or AUTHORIZED (owner decision, section 16).
* Refund recording never restores inventory or cancels orders; notifications do not change that and cannot.

## 5. Identity, idempotency, transactions

`dedupeKey` is derived from the verified event, never random, lower-case, 3–200 characters of `[a-z0-9:_.-]`:

```
order:<orderId>:new | order:<orderId>:placed | order:<orderId>:status:<status>
payment:<paymentId>:confirmed | :failed | :cancelled | :cod_collected
refund:<refundRecordId>:recorded
stock:<inventoryTransactionId>:low | :out
case:<reconciliationCaseId>
```

* `UNIQUE(userId, dedupeKey)` plus `INSERT … ON CONFLICT DO NOTHING` (`createMany skipDuplicates`) makes every emission
  idempotent under retries and concurrency, with no read-then-write race.
* A repeat with the **same identity but a different payload** keeps the first row, logs
  `notifications.idempotency_conflict` (safe identifiers only) and reports it in the result.
* Because emission shares the business transaction, a rolled-back business change leaves no notification and a committed one
  never lacks its notification.
* The stock identity is the inventory-ledger row, so the same stock movement can never alert twice, while a later,
  separate crossing alerts again.

## 6. Failure and retry

A notification persistence failure **propagates and rolls the business transaction back**. The owner of the retry then
re-drives it: the payment provider redelivers the webhook on a 5xx, and checkout replays by `checkoutKey`. This was chosen over
swallowing the error in a savepoint because a swallowed failure would lose the notification permanently (the duplicate
`PaymentEvent` short-circuits any later redelivery). Verified against PostgreSQL with an injected constraint failure: the
webhook is not acknowledged, payment/order/event rows are unchanged, and after the fault is removed the redelivery produces
exactly one notification; a failed checkout leaves no order and restores stock, and the retry with the same key succeeds.

The trade-off, stated plainly: a notification-table outage blocks checkout and payment application until it is fixed.
Notifications are written to the same database as orders, so a separate outage is not expected, but the coupling is real.

## 7. Audience separation and authorization

* `audience` is stored and enforced by a `CHECK` that ties each type to exactly one audience. Every query is scoped by
  `(userId, audience)`; an administrator who is also a customer has two separate inboxes and two separate bells.
* The customer recipient always comes from the Auth.js session (`getCustomerRecipientId`, UUID-checked). The administrator
  recipient comes from `requireAdminRecipientId`, which re-reads the **database** role on every call, never the session
  claim. A demoted administrator loses access on the next request (tested).
* Every route and Server Action authorizes independently. Requests carrying `userId`, `recipientId`, `audience`, unknown
  query parameters, bad limits or malformed cursors are rejected with 400. A foreign or non-existent id is
  indistinguishable in the response, and cross-audience marks do nothing (IDOR tests).
* Customers get 403 from the admin endpoints and the standard 404 from `/admin/notifications`, like every other admin page.
* Stored and rendered text contains order numbers, amounts from persisted records, product/variant names and SKUs for
  administrators. No addresses, phone numbers, provider payloads, HMAC material, reconciliation notes or free text.
* Links are produced from a closed set keyed by the validated resource type and UUID; a hostile id yields no link.
* The three public AI routes and all private AI/account/checkout/admin protections are untouched (guard tests).

## 8. Reading, read state, performance

* List: keyset pagination on `(createdAt desc, id desc)` with an opaque `{t,i}` cursor; default 20, maximum 30 per page.
* Unread count: bounded (`count` with `take: 100`), shown as “99+”. The badge polls **only** the count endpoint every 60 s
  while the tab is visible (and once when it becomes visible); the list is fetched when the dropdown or page opens.
* Mark-read / mark-all are scoped by `(userId, audience)` in the `WHERE`; the response carries the server's unread count and
  the UI reconciles to it, rolling back on failure. A custom event keeps the header badge and an open page in step.
* Rate limits (in-memory per instance, like the rest of the app): reads 120/min, writes 60/min per user.
* Measured on PostgreSQL 16 with ~200,000 rows (200 users × 1,000; one user 1,000 rows, 100 unread):

| Query | Plan | Execution |
| --- | --- | --- |
| first page | index-only scan on `Notification_userId_audience_createdAt_id_idx` | 0.1 ms, 6 buffers |
| next page (cursor) | same index, row-comparison condition | 0.05 ms, 5 buffers |
| unread count (cap 100) | partial index `Notification_unread_idx` | 0.15 ms, 32 buffers |
| purge scan | `Notification_createdAt_idx` | sub-millisecond; 49,900-row purge took 2.6 s end to end |

The old `(userId, isRead, createdAt)` and `(userId, createdAt)` indexes were dropped as redundant; the plans above show the
new ones cover every query. Real production volumes will differ; re-measure after launch.

## 9. Localization and UI

* Rows store `type` and structured `params`; the viewer's locale renders title and message (`render.ts`). Money, numbers and
  relative times use the shared formatters; Latin tokens (order numbers, SKUs) are isolated in RTL. A canonical English
  snapshot is stored only as a fallback if parameters are ever unreadable. All 74 `notif*` keys exist in both
  dictionaries (test), reusing established Arabic wording for repeated English strings (an existing i18n test enforces it).
* Customer bell and administrator bell are visually and verbally distinct (bell vs shield icon, different accessible names),
  at both header positions with one poll loop per audience. Severity uses icon plus screen-reader text, never colour alone.
* Pages: `/account/notifications` (list, load more, mark all read, preferences) and `/admin/notifications`. Empty, loading,
  error-with-retry and rate-limited states exist for each.
* Browser QA (section 14) covered EN/AR × desktop/tablet/narrow mobile, keyboard, long text, 130 unread, empty list.
* Behaviour carried over from the baseline and unchanged: right after signing in, the server-rendered header still shows
  “Sign in” until the next full load; the bells appear with the signed-in header.

## 10. Preferences

One switch, `orderUpdates` (default on; no row means on): order-placed and non-cancellation status updates. Payments,
refunds, cash collection, cancellations and every administrator alert are essential and have no control. Opting out skips
only optional drafts at emission time (existing rows are untouched). The form is a Server Action keyed by the session user
and rejects recipient fields.

## 11. Delivery channels

| Channel | Status |
| --- | --- |
| In-app (bell, pages) | implemented and verified |
| Email, SMS, WhatsApp, push, third-party | **not implemented**; no provider, SDK or recurring cost was added |
| Browser push / service worker | not implemented; a source test forbids it in the notification code |
| WebSockets / SSE / queues / Redis | not added; polling a bounded count endpoint is sufficient and cheap (section 8) |

## 12. Retention

Proposed policy (constants in `lib/notifications/constants.ts`, owner to confirm):

| Rows | Deleted when |
| --- | --- |
| customer, read | read more than 90 days ago |
| customer, unread | older than 180 days |
| administrator, read | read more than 30 days ago |
| administrator, unread | older than 90 days |

Customer rows tied to an **open** order (not DELIVERED/CANCELLED) are never purged. The purge touches the `Notification` table
only: never `PaymentEvent`, `PaymentReconciliationCase`, refund records, `AdminAuditEvent`, orders or AI conversations (source
test). Run it with `npm run notifications:purge` (dry run: counts, deletes nothing) and `npm run notifications:purge -- --confirm`
(batched, idempotent). **Nothing schedules it.** Before launch the owner must either run it on a schedule or accept unbounded
growth; a scheduler needs an owner decision and was not added.

## 13. Database changes and rollback

Two additive migrations (existing migrations untouched, fresh replay of all 21 verified, legacy-row upgrade verified):

1. `20261216090000_notification_types` – adds ten `NotificationType` values (separate because a new enum value cannot be used
   in the transaction that adds it).
2. `20261216091000_notification_infrastructure` – enums `NotificationAudience`, `NotificationResourceType`; columns
   `audience`, `resourceType`, `resourceId`, `dedupeKey`, `params`; `orderId` nullable; backfill of legacy `NEW_ORDER` rows
   (read state preserved, with a safety check before `NOT NULL`); new unique/list/unread/age indexes; four `CHECK`
   constraints; table `NotificationPreference`.

The partial index and `CHECK` constraints exist only in raw SQL (Prisma cannot model them), the same as in earlier phases.
Honest verification note: the genuine Prisma schema engine could not be downloaded in the build sandbox (the network proxy
refused it), so `prisma migrate diff` was **not** run. `prisma validate` and `prisma generate` passed, migrations were
replayed with `psql ON_ERROR_STOP`, and the table, indexes, constraints and foreign keys were compared with the schema by
hand. Run `prisma migrate diff` on a machine with engine access before release; expect it to mention the partial index and
checks only.

Rollback (application first, then data; enum values cannot be removed without recreating the type, which is not recommended):
deploy the previous application build (it only reads `NEW_ORDER` rows, which keep their old columns); then, only if a full
revert is required, delete non-legacy rows (`audience = 'CUSTOMER' OR type <> 'NEW_ORDER'`), drop `NotificationPreference`,
the four checks and the new indexes, restore `UNIQUE(userId, orderId, type)` and the two old indexes, make `orderId` NOT NULL
and drop the five new columns and two enums. Take a backup first.

## 14. Tests and verification

* Unit and source guards: `tests/notifications-phase7.test.ts` (definitions, identity, cursor, rendering EN/AR, links,
  no-leak, only-the-library-writes, no client import of server code, no recipient from the client, no external channel
  code, retention safety, admin page guard).
* PostgreSQL: `tests/integration/notifications-phase7-db.test.ts` (isolation, IDOR, demotion, validation, pagination,
  checkout replay and 8-way concurrency, status/COD/webhook/refund/stock/reconciliation flows, late PAID after refund,
  REFUND_REPORTED, conflicting payload, constraint probes, failure-and-retry for webhook and checkout, retention).
* Legacy tests adapted for the new model only: `notifications-db.test.ts` (new columns and `(userId, dedupeKey)`),
  `refund-recording-db.test.ts` (the snapshot excludes `REFUND_RECORDED`, which is now asserted separately: exactly one per
  persisted refund, addressed to the order's customer), the three pinned migration lists, and the Phase 4F byte-identity
  guard (the two Phase 7 clauses in `createOrder` are swapped back to the baseline text before hashing, so the original hash
  still proves every other byte is unchanged). No guarantee was weakened.
* Browser QA: Chromium (Playwright) against a disposable database and a dev server, 126 checks: EN/AR, RTL/LTR, desktop,
  tablet, 360 px mobile, keyboard (Escape, focus), long product name, 130 unread (“99+”), empty list, paging, mark read,
  mark all, preferences, customer blocked from admin pages and API. It found and fixed a real defect (an invalid menu
  label crashed the dropdown) and a horizontal overflow of the account and admin layouts at 360 px that the extra nav link
  exposed. No real Paymob sandbox was used; provider callbacks are simulated and signed with a test secret.

## 15. Extension points

* **Phase 8 (Customer Support)** (done): the three support types above were added exactly this way: `NotificationType`,
  `definitions.ts` (`PARAM_SCHEMAS`, `partsOf`, audience map), the dictionaries and `render.ts`, emitted from the support
  service's transaction through `lib/notifications/events.ts` (`notifySupport*`). Nothing in Phase 7 depends on support code.
  Message text never enters the parameters. See `docs/customer-support.md` section 7.
* **Track B / AI**: Phase 7 does not touch AI code or routes and no notification text is AI-generated. Any future AI-triggered
  notification must go through the same verified-event path and `emit*` functions.
* **New channels**: add a delivery step that reads committed rows (an outbox) rather than sending inside the business
  transaction; this needs an owner decision on provider, cost and consent.

## 16. Owner decisions needed

1. Retention periods and who runs the purge (section 12).
2. Whether a customer should be told when a provider-reported refund is awaiting verification (currently not).
3. Whether a payment-initialisation failure should notify the customer (currently not).
4. `LOW_STOCK_THRESHOLD` (5) and whether it should be per product.
5. Whether administrators who are also customers should keep two bells (currently yes).
6. Whether a notification outage may block checkout/payment application (section 6) or an outbox should be introduced.

## 17. Limits

Rate limits and the poll timer are per instance/tab. Polling means up to 60 s of badge delay. The notification table sits
in the same database as orders. The admin inbox is shared (all administrators receive each alert, capped at 100
recipients, each with their own read state).
