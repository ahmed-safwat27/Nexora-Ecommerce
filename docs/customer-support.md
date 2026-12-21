# Customer Support (Commerce Phase 8)

A human customer support system for Nexora: customers open conversations, write to the team, follow the status and keep a
history; administrators work a shared inbox, reply, change status and see what still needs an answer. It is **not** an AI
chatbot and contains no AI code. Delivery report with the exact verification numbers: [`CHECKPOINT_PHASE8.md`](../CHECKPOINT_PHASE8.md).

Contents: 1 Scope and architecture · 2 Audit matrix (baseline) · 3 Conversation lifecycle · 4 Authorship and immutability ·
5 Read and unread · 6 Idempotency and concurrency · 7 Notifications · 8 Ownership and isolation · 9 Rate limits ·
10 Support hours · 11 Localization · 12 Attachments (deferred) · 13 Retention (owner decision) · 14 Database changes,
migration and rollback · 15 Performance · 16 Limitations · 17 Future AI hand-off boundary · 18 What Phase 9 must provide ·
19 Owner decisions · 20 Verification

## 1. Scope and architecture

Four layers, each with one job:

| Layer | Where | Responsibility |
| --- | --- | --- |
| Customer UI | `app/(root)/account/support/…`, `components/support/…` | List, new request, thread; plain-text rendering; draft preservation; polling while the tab is visible |
| Admin operations | `app/(root)/admin/support/…`, `components/admin/support-nav-badge.tsx` | Shared inbox, queue counts, detail with safe customer/order context, reply, status actions |
| Domain services | `lib/support/*`, `lib/actions/support.actions.ts`, `app/api/support/**` | Validation, state machine, authorization, idempotency, transactions, notifications, audit, rate limits |
| Persistent storage | `SupportConversation`, `SupportMessage` (+ `Notification`, `AdminAuditEvent` rows written in the same transaction) | The only source of truth |

Module map (`lib/support/`): `model.ts` (constants, limits, error codes), `state-machine.ts` (the only place that decides what
may happen next), `validation.ts` (normalisation, zod parsers, `escapeLike`), `payload.ts` (canonical payload hash),
`cursor.ts`, `http.ts` (message-window parsing for the polling routes), `client.ts` (idempotency keys, drafts, error text),
`service.ts` (the six write operations), `queries.ts` (all reads, allow-listed DTOs).

Server Actions (`lib/actions/support.actions.ts`) are public POST endpoints, so **each one authorizes itself**: customer
actions take the actor from the session; administrator actions re-read the role from the database through
`getAdminActorId` (a stale or demoted session cannot act); the rate limit runs before parsing, keyed by user id.

The UI is shared between audiences (`support-thread.tsx`) and uses only the existing design system (no new UI library).

## 2. Audit matrix (baseline at the start of Phase 8)

| Area | Baseline finding | Phase 8 outcome |
| --- | --- | --- |
| `SupportConversation` | One conversation per customer (`customerId` unique); status `OPEN`/`CLOSED` only; no subject, category or order link; denormalised unread counters | Many conversations per customer; four statuses; subject, category, optional order; per-conversation message sequence and read cursors |
| `SupportMessage` | `VARCHAR(2000)`, per-message `readAt`, no ordering key, no idempotency, updatable | Gapless `seq`, author-scoped idempotency key + payload hash, append-only trigger; `readAt` kept but unused |
| Customer UI | One chat panel, polled every 5 s, no history list | List with unread and keyset pagination, new-request form, thread; 15 s visible-tab polling |
| Admin UI | Flat list and a chat view, 5 s polling, close/reopen buttons | Inbox with views, search, unread filter, queue counts; detail with context; status actions; 60 s badge poll |
| Status | A customer message **silently reopened a CLOSED** conversation | State machine; a customer reply reopens only `RESOLVED`; `CLOSED` is never reopened by the customer |
| Ownership | Customer id from the session (correct); admin helper `adminUserId()` duplicated the role lookup | Ownership enforced inside the service on every operation; one shared admin check re-reading the database role |
| Read/unread | Counters incremented and zeroed in application code, per-message flags | Cursor comparison (`lastAdminSeq > customerReadSeq`); cheap, race-free, partial indexes |
| Admin replies | Authorship from the session; no audit trail | Authorship derived server-side; every reply and status change writes an `AdminAuditEvent` in the same transaction |
| Automatic reply | **A fake "auto-reply" message authored by the first administrator user was inserted after every customer message** | Removed. Nothing is ever written in a person's name; there is no automated reply of any kind |
| Notifications | None for support (Phase 7 had no support types) | Three types through the Phase 7 service, same transaction, stable identity (section 7) |
| Rate limiting | `SUPPORT_MESSAGE_PER_USER` (10/min) on customer messages only | Added limits for create, administrator reply, status change and mark-read (section 9) |
| Attachments | None | Still none (section 12) |
| Retention | Foreign keys only; no deletion code | Preserved exactly; proposal and owner decision in section 13 |
| Localization | A few `support*` strings; two strings made promises the business had not approved ("reply within a day", closed note) | One-to-one EN/AR keys for every new string; the two promises removed |

Other baseline defects found and fixed: the customer message list and admin list polled every 5 s (now 15 s thread / 60 s badge,
visible tab only); close and reopen were unaudited `updateMany` calls.

## 3. Conversation lifecycle

Statuses: `OPEN`, `WAITING_FOR_CUSTOMER`, `RESOLVED`, `CLOSED`. There is deliberately no "in progress" status because there
is no assignment (section 16).

| Event | Result |
| --- | --- |
| Customer creates a request | Conversation + first message in one transaction; status `OPEN` |
| Customer replies | `OPEN` or `WAITING_FOR_CUSTOMER` → `OPEN`; `RESOLVED` → `OPEN` (reopen); `CLOSED` → rejected (`CONVERSATION_CLOSED`), the customer is offered "Start a new request" |
| Administrator replies | Allowed in `OPEN` / `WAITING_FOR_CUSTOMER` → `WAITING_FOR_CUSTOMER`; in `RESOLVED` / `CLOSED` → `CONVERSATION_CLOSED` (reopen first) |
| Administrator changes status | `OPEN`/`WAITING_FOR_CUSTOMER` → `RESOLVED` or `CLOSED`; `RESOLVED` → `OPEN` or `CLOSED`; `CLOSED` → `OPEN` (explicit reopen only). Anything else is `INVALID_TRANSITION` |

Every transition is decided in `lib/support/state-machine.ts` and enforced in the service while the conversation row is
locked, so two simultaneous requests cannot both act on a state that is no longer true. The UI hides actions that would be
rejected, but the server never relies on that.

## 4. Authorship and immutability

* The author of a message is derived on the server from the authenticated actor and the conversation's customer. There is no
  request field for sender, role or conversation owner that is trusted.
* Messages are **append-only**. A `BEFORE UPDATE` trigger (`SupportMessage_append_only`) rejects any change to content,
  sender, role, creation time, conversation, `seq` or the idempotency identity. Only the legacy `readAt` column is not covered.
  There is no edit or delete in the application.
* Content is plain text (2,000 characters). Input is normalised (Unicode NFC, CRLF → LF), control characters are rejected and
  bidirectional override characters (U+202A–202E, U+2066–2069) are stripped so text cannot visually reorder itself.
* Content is rendered as text only (React text nodes with `whitespace-pre-wrap` and `dir="auto"`); there is no HTML or
  Markdown interpretation anywhere, and no `dangerouslySetInnerHTML` in the support code (a guard test enforces it).
* Message bodies are never written to logs, to notification parameters, or to audit metadata.

## 5. Read and unread

* Each message has a per-conversation `seq` (1, 2, 3 … with no gaps). The conversation stores `messageSeq`,
  `lastCustomerSeq`, `lastAdminSeq`, `customerReadSeq` and `adminReadSeq`.
* Unread for the customer: `lastAdminSeq > customerReadSeq`. Unread for administrators: `lastCustomerSeq > adminReadSeq`.
* **Sending never moves a read cursor.** Only an explicit mark-read does, and only forward (the update applies only when it
  would raise the cursor, capped at the last message): a late or replayed mark-read cannot make a conversation unread again. The thread view calls mark-read when it is opened and when new messages
  arrive while it is visible. Mark-read writes no audit row and sends no notification.
* **Read state is shared across administrators**: when any administrator opens a conversation, it is read for all of them.
  This follows from "shared inbox, no assignment"; per-administrator read state is an owner decision (section 19).
* "New" markers in the thread are frozen at the moment the page was opened, so messages do not lose their marker the instant
  they are marked read. The administrator sees "Seen by customer" under the last administrator message the customer has read.
* Nav badges count **conversations** with unread messages (capped at 100 in the query), served by partial indexes.

## 6. Idempotency and concurrency

Every write carries a client-generated UUID idempotency key. Keys are scoped to the author (`UNIQUE(senderId, idempotencyKey)`)
so one person cannot collide with or probe another's keys. A SHA-256 `payloadHash` of the canonical payload is stored beside it.

| Same key again, with… | Result |
| --- | --- |
| the same content | The original message is returned (a replay): no second message, no second notification, no second audit row |
| different content | `IDEMPOTENCY_CONFLICT` (the earlier message is untouched) |

* Creating a conversation takes a transaction-scoped advisory lock derived from `(customerId, key)`, so two concurrent creates
  with one key yield exactly one conversation and one first message.
* Replies lock the conversation row with `SELECT … FOR UPDATE`; `seq` is `messageSeq + 1` inside that lock, so numbering is
  gapless and unique even under concurrent sends (also guaranteed by `UNIQUE(conversationId, seq)`).
* A unique-violation race (P2002) is re-run once, which then takes the replay path.
* The browser keeps the key with the draft in `sessionStorage`; a failed send keeps the text and the same key, so a retry is
  safe even if the first response was lost after commit. If the person edits the text after a failure, a new key is generated.
  The error wording says "We could not confirm that this was sent. Please send it again: it will not be sent twice." because
  a lost response does not prove nothing was stored.

## 7. Notifications

Phase 7's service is reused (no new table); business code reaches it only through `lib/notifications/events.ts`
(`notifySupportMessageReceived`, `notifySupportReply`, `notifySupportStatusChanged`). Phase 7's architecture guard test forbids
anything else.

| Type | Audience | Trigger | Stable identity (`dedupeKey`) | Parameters | Link |
| --- | --- | --- | --- | --- | --- |
| `SUPPORT_MESSAGE_RECEIVED` | every administrator | a persisted customer message (new conversation or reply) | `support:<messageId>:received` | `{ category, isNew }` | `/admin/support/<id>` |
| `SUPPORT_REPLY_RECEIVED` | the conversation's customer | a persisted administrator reply | `support:<messageId>:reply` | `{}` | `/account/support/<id>` |
| `SUPPORT_STATUS_CHANGED` | the conversation's customer | an audited administrator change to `OPEN`, `RESOLVED` or `CLOSED` | `support:<auditEventId>:status` | `{ status }` | `/account/support/<id>` |

* Written **in the same transaction** as the message/status change: if the notification cannot be written, the whole operation
  rolls back and returns a retryable error (`UNAVAILABLE`); the idempotency key makes the retry safe.
* Parameters never contain message text, names, e-mail addresses or order numbers. The visible text is rendered per viewer in
  that viewer's language at read time.
* Reading, mark-read, and the customer moving a conversation to `OPEN` by replying generate nothing beyond the message
  notification. Moving to `WAITING_FOR_CUSTOMER` (a reply) is notified by the reply notification, not by a status one.
* Support notifications are "essential" in Phase 7's sense (they ignore the optional-notification preference).
* **Refunds:** a support message that mentions a refund changes nothing about any refund, order, payment or stock, and no
  support text implies that a refund was executed. Nexora never executes a Paymob refund; an administrator-recorded refund
  keeps its own Phase 6/7 path and notification.

## 8. Ownership and isolation

* A customer can only ever read or write conversations whose `customerId` is theirs; the check is in the service, not only in
  the page. A conversation that is someone else's, missing, or has a malformed id produces the **same** answer: the page shows
  the standard not-found page and the API returns `404 Not found` with an identical body, so existence is not revealed.
* A related order must belong to the customer (checked on the server; `ORDER_NOT_FOUND` otherwise). The order selector offers
  at most 50 of the customer's own recent orders. Administrators see only a safe subset of the order: number, status, total,
  payment method and status, date, and a link. **Never** the shipping address, phone, provider reference or notes.
* Administrator pages and APIs re-read the user's role from the database on every request. A regular customer gets the
  not-found page on admin pages and `403` on admin APIs; a demoted administrator loses access immediately even with a valid session.
* DTOs are allow-lists: no `senderId`, `customerId`, password hash or internal columns are ever serialised to the browser.
* There are no internal administrator notes (owner decision, section 19), so nothing internal can leak to a customer.
* Customer and administrator notifications are separated by the Phase 7 audience model.

## 9. Rate limits

Existing in-memory limiter (`lib/rate-limit.ts`), keyed by **user id** (forwarded headers are never trusted), applied before
parsing:

| Operation | Limit | Block |
| --- | --- | --- |
| Create a conversation | 5 per hour | 15 min |
| Customer message | 10 per minute (existing limit, reused) | 5 min |
| Administrator reply | 30 per minute | 1 min |
| Status change | 30 per minute | 1 min |
| Mark read (both audiences) | 120 per minute | 30 s |

The limiter is **per application instance**. With more than one instance the effective limit is multiplied by the instance
count. This is the same limitation as every other limiter in the project; a shared store (for example Redis) is a Phase 9 /
scaling decision and no paid anti-spam service is used.

## 10. Support hours

The published hours reuse `SUPPORT_AUTO_REPLY_HOURS` in `lib/support.ts` **unchanged** (English: Monday to Friday, 9:00 AM–6:00 PM
(EET), with the Arabic equivalent). The constant keeps its historical name although the automatic reply is gone; the old pure helper `buildAutoReplyMessage` remains in
`lib/support.ts` marked `@deprecated`, is called nowhere, and is kept only because its original unit test still covers it. Hours are
shown as information only. There is no promise of a response time, no SLA, no estimated wait, no fake human reply and no AI reply.

## 11. Localization

* Every new string exists in English and Arabic (about 137 keys per language); the repository's i18n tests require one EN string
  for one AR string and a label for every Prisma enum value (`supportCategory` was added to the enum-label groups).
* The layout follows the document direction: logical alignment, so in Arabic (RTL) the person's own messages sit on the left
  and the team's on the right, mirrored from English. User-written content uses `dir="auto"`.
* Notification texts are rendered per viewer from structured parameters, not stored as text.
* User content is never translated.
* Error responses are stable codes (`VALIDATION`, `NOT_FOUND`, `FORBIDDEN`, `RATE_LIMITED`, `CONVERSATION_CLOSED`,
  `INVALID_TRANSITION`, `IDEMPOTENCY_CONFLICT`, `ORDER_NOT_FOUND`, `UNAVAILABLE`); the interface turns them into localised text.
  Only `UNAVAILABLE` and `RATE_LIMITED` are marked retryable.

## 12. Attachments (deferred)

Support is text-only. Attachments need storage, malware scanning, size and type policy, privacy review and a retention
decision, none of which exist; they are a future enhancement and out of scope for this phase.

## 13. Retention (owner decision)

**Preserved behaviour:** nothing deletes support data. The existing foreign keys are unchanged: deleting a customer cascades to
their conversations, a message's sender is `RESTRICT`, orders `RESTRICT` to the user, and the new `relatedOrderId` is
`SET NULL` (removing an order never removes support history). Phase 8 adds no deletion code and no scheduled job.

**Proposal for the owner to approve or change** (nothing below is implemented):

1. Keep conversations and messages for a fixed period after they were last active while `RESOLVED` or `CLOSED` (the period is
   the owner's call and must reflect legal and tax advice; a common starting point is 24 months).
2. On expiry, **delete** the conversation and its messages in one transaction (soft deletion adds nothing here because
   messages are append-only and carry personal data), after a dry run that reports counts, in the style of
   `npm run notifications:purge` (dry run by default, `--confirm` to act).
3. Honour an erasure request for a customer by deleting that customer's conversations, except where the business must keep
   records (a dispute or legal hold), which needs a written policy.
4. Run the purge from an operator-owned scheduler. Phase 8 does not provide one (Phase 9).
5. Optionally auto-close `RESOLVED` conversations after N days of silence (also needs the scheduler).

## 14. Database changes, migration and rollback

Two additive migrations; no existing migration was edited.

| Migration | Content |
| --- | --- |
| `20261217090000_support_types` | Enum values only (`ADD VALUE IF NOT EXISTS`): `SupportConversationStatus` gains `WAITING_FOR_CUSTOMER` and `RESOLVED`; `NotificationType` gains the three support types; `NotificationResourceType` gains `SUPPORT_CONVERSATION`. Separate because PostgreSQL cannot use a new enum value in the transaction that adds it |
| `20261217091000_support_customer_conversations` | `SupportCategory` type; new conversation columns (`subject`, `category`, `relatedOrderId`, `messageSeq`, the four cursors, two timestamps); new message columns (`seq`, `idempotencyKey`, `payloadHash`); **backfill** of `seq` and of the cursors from the baseline's per-message `readAt` flags (who had read what is preserved); `customerId` no longer unique; indexes (below); CHECK constraints (subject length, cursor ordering, non-blank content, positive `seq`, key/hash pair); the append-only trigger; the replaced `Notification` CHECK constraints that admit the new types |

Indexes added: `(customerId, lastMessageAt DESC, id DESC)` (customer list), partial
`(lastMessageAt DESC, id DESC) WHERE lastCustomerSeq > adminReadSeq` (admin unread), partial `(customerId) WHERE lastAdminSeq >
customerReadSeq` (customer badge), `(lastMessageAt DESC, id DESC)` (default admin inbox; measured below), unique
`(conversationId, seq)` and unique `(senderId, idempotencyKey)`. The baseline's counter index was dropped because the counters are
no longer maintained. The partial indexes and CHECKs are SQL-only (Prisma cannot model them); a future `migrate dev` diff must
not drop them.

**Deploy:** back up the database, run `prisma migrate deploy`, deploy the application. Existing conversations keep working:
legacy rows have no subject (the UI falls back to a generic title), category `OTHER` and their per-message order is preserved.

**Rollback** (`scripts/phase8-support-rollback.sql`, one transaction, rehearsed on a scratch database): stop the Phase 8
application, back up, then `psql -v ON_ERROR_STOP=1 -f scripts/phase8-support-rollback.sql` (the script opens and commits its own transaction; do not add `-1`, it only produces two harmless transaction warnings), then deploy the Phase 7 build.
It refuses (and changes nothing) if any customer has more than one conversation, because the Phase 7 schema cannot hold that:
export or merge them first. It deletes support notifications, restores the Phase 7 CHECK constraints, maps `RESOLVED` → `CLOSED`
and `WAITING_FOR_CUSTOMER` → `OPEN`, rebuilds the legacy unread counters and `readAt` flags from the cursors, drops the trigger,
function, constraints, indexes and columns, restores the unique customer index and the counter index, and removes the two rows
from `_prisma_migrations` if that table exists. **PostgreSQL cannot remove enum values**, so the added values remain
(harmless). Subjects, categories, order links and idempotency keys are discarded by design; messages are kept.

`prisma migrate diff` could not run in the build sandbox (the schema engine cannot be downloaded); replay of all 23 migrations
on a fresh database and rollback parity (the schema after rollback equals the Phase 7 baseline except the added enum values) were
used instead. Run `migrate diff` on a machine with network access before release.

## 15. Performance

All reads are bounded: keyset pages (20 by default, 50 maximum), message windows (30 by default, 50 maximum), order options (50),
search terms (100 characters), unread counts capped at 100, explicit column selection and no per-row follow-up queries.
No WebSockets, Redis, brokers or microservices were introduced; the interface polls only while the tab is visible
(thread 15 s, badges 60 s).

Measured on a scratch database with **100,000 conversations and 230,206 messages** (20,000 customers; 4,540 conversations
unread for administrators), real query functions, median of 30 runs, local PostgreSQL 16:

| Query | Median |
| --- | --- |
| Administrator inbox, all views, first page | 1.6 ms (22.0 ms before the activity index was added: sequential scan + top-N sort) |
| Inbox, awaiting support / unread only, first page | 1.5 ms / 1.5 ms |
| Inbox, page 42 by keyset (deep) | 1.4 ms |
| Inbox search by subject (substring) | 5.2 ms |
| Inbox search by customer name/e-mail (substring) | 92.8 ms (see limitations) |
| Queue summary (five counts) | 8.0 ms |
| Administrator / customer unread badge | 0.3 ms / 0.2 ms |
| Customer list (own conversations) | 0.7 ms |
| Customer thread (conversation + latest 30 messages) | 1.3 ms |
| Thread poll (messages after a sequence) | 0.5 ms |
| Administrator thread (detail + latest 30 messages) | 2.0 ms |

`EXPLAIN ANALYZE` shows an index scan for every hot statement above (customer list, both unread counts, the unread page, the
status-filtered page, the message window). These are local, single-user timings on synthetic rows: they show the plans scale,
not production latency under load.

## 16. Limitations

* **Shared inbox, no assignment, no permissions beyond `ADMIN`.** Any administrator can answer anything. Assignment and finer
  roles are a future extension point (a nullable `assignedToId` plus a status such as "in progress", and per-administrator
  read cursors in a join table).
* **Rate limits are per instance** (section 9).
* **Polling, not push.** A new message appears within about 15 s in an open thread and within 60 s in a badge. There is no
  email or SMS channel; a customer who does not open the site learns of a reply only when they do.
* **Search by customer name or e-mail is a substring scan** (about 93 ms at 100,000 conversations). Acceptable for an
  administrator tool; the remedy is a `pg_trgm` index, which needs an extension and a database-owner decision.
* **No internal notes, no attachments, no canned replies, no merge or split of conversations, no customer-side delete.**
* **No SLA, response-time or workload metrics** anywhere, by design.
* Prisma's `contains` passes `%` and `_` to `ILIKE` unescaped. The search input is escaped by `escapeLike` in `queries.ts`; any
  future Prisma `contains` over user input elsewhere in the project has the same behaviour and should be checked.
* The related-order link for customers goes to the orders list (`/account/orders`), because the customer has no per-order
  detail page; administrators get a direct link to `/admin/orders/<id>`.
* Page-level not-found responses are sent with HTTP 200 once the app-wide loading page has started streaming (a framework
  behaviour that affects every route, not only support). The content is the standard not-found page and carries no data.
* In a production build the browser logs a small, constant number of Content-Security-Policy console messages per page load
  (inline script/style), identical on pages that Phase 8 did not touch. It is not caused by Phase 8 and is listed for Phase 9.

## 17. Future AI hand-off boundary (not implemented)

Human support and any future AI assistant must stay separate:

* No support model references an AI model and no AI model references a support model (a guard test checks that no `Support*`
  model has a relation to an `Ai*` model, and that `lib/support` imports nothing AI-related).
* Nothing in `lib/support` calls a model, and no message in a support conversation is ever generated; administrator messages
  are always written by an authenticated administrator.
* **Integration point, when the owner decides on a hand-off policy:** a hand-off is one explicit server-side call to
  `createCustomerConversation(db, customerId, { subject, category, relatedOrderId?, content, idempotencyKey })` made on behalf of
  the signed-in customer, with content the customer has seen and confirmed (for example a summary they can edit). It creates
  an ordinary human conversation that notifies administrators through the normal path. The AI side must not receive support
  messages, administrator identities or internal data, and an AI reply must never be stored as a support message.

## 18. What Phase 9 must provide

* A scheduler (or operator procedure) for the retention purge and, if wanted, auto-closing resolved conversations.
* A shared rate-limit store if the application runs on more than one instance.
* Monitoring and alerting for support notification failures (they roll the operation back with a retryable error) and for the
  size of the unanswered queue; a decision whether an unanswered-queue age metric is wanted (none exists now).
* An email or other external channel decision for support replies (consent, provider, cost).
* `prisma migrate diff` and a migration rehearsal on production-like data; a production-build CSP review.
* The real-device and assistive-technology checks listed in the release checklist.

## 19. Owner decisions

1. Retention period, deletion vs. anonymisation, erasure and legal-hold policy (section 13).
2. Whether administrators need internal notes (not built; they would need their own table and never reach the customer DTOs).
3. Whether `RESOLVED` conversations should auto-close after N days (needs the scheduler).
4. Whether read state should be per administrator, and whether conversations should be assigned.
5. Whether to add a cap on active conversations per customer (today only the creation rate limit applies).
6. Whether and when to add attachments, and an email channel for replies.
7. The human hand-off policy for a future AI assistant (section 17).

## 20. Verification

Exact commands and results are recorded in [`CHECKPOINT_PHASE8.md`](../CHECKPOINT_PHASE8.md). Coverage in short: unit and source
guards (`tests/support-phase8.test.ts`) and four PostgreSQL integration suites (`tests/integration/support-customer-db.test.ts`,
`support-admin-db.test.ts`, `support-security-db.test.ts`, `support-integrity-db.test.ts`) covering customer flows,
administrator flows, isolation (customer A vs B, customer vs administrator, demoted/stale administrator, existence leaks),
idempotency and concurrency, the append-only trigger, notifications and rollback behaviour; plus browser QA in Chromium in
English and Arabic at three widths. Totals are deliberately not repeated here.
