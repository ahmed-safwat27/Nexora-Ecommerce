# Checkpoint: Commerce Phase 8, Customer Support

Branch `track-a/phase-8-customer-support`, built on the Phase 7 checkpoint `Nexora_PHASE7_checkpoint.zip` (SHA-256
`6e944d9ac82708d6216175f5293b1689dc1afb9e176545b5e8df94eb6ccd595a`, verified; `unzip -t` and `git fsck` clean). Baseline commit
`13fd55a02483bfc52ab6f47173b058c376b7859e` (branch `track-a/phase-7-notifications`, clean tree). Earlier checkpoint files are
unchanged. Design reference: `docs/customer-support.md`.

## 1. Audit findings (baseline)

The full matrix (13 areas) is in `docs/customer-support.md` section 2. The findings that changed the design:

* One conversation per customer (`customerId` unique), `OPEN`/`CLOSED` only, denormalised unread counters, per-message `readAt`,
  no subject, category, order link, ordering key or idempotency.
* **`sendCustomerMessageAction` inserted a fake "auto-reply" authored by the first administrator user** after each customer
  message. Removed.
* A customer message **silently reopened a CLOSED conversation**. Now rejected.
* Administrator close/reopen were unaudited `updateMany` calls; `adminUserId()` duplicated the role lookup.
* Both UIs polled every 5 s. Two strings promised "reply within a day" and a closed-conversation note nobody had approved; removed.
* Baseline test run before any change: 1400 tests, 1400 pass, 0 fail, 0 skipped (932 without a database); `tsc`, ESLint and
  `prisma validate` clean.
* This baseline contains **no Track B artifacts** (no `AiConversation`, `AiMessage`, AI routes or `/assistant`); nothing AI was touched.

## 2. Reused functionality

`SupportConversation` / `SupportMessage` models and their relations; the Phase 7 notification service, `UNIQUE(userId,
dedupeKey)` identity and renderer (through `lib/notifications/events.ts` only); `lib/admin/authz.ts` (`getAdminActorId`,
`assertAdminInTransaction`) and `AdminAuditEvent`; the in-memory limiter and the existing `SUPPORT_MESSAGE_PER_USER`;
`SUPPORT_AUTO_REPLY_HOURS` unchanged; the design-system components, the cursor codec, the two-layer i18n and enum-label tests.

## 3. New functionality

* Customer: create a request (subject, optional category, optional own order, first message, atomic), paginated own-only list with
  unread state, thread without internal data, idempotent replies, draft preserved on failure, reopen of `RESOLVED` by replying,
  "Start a new request" for `CLOSED`.
* Administrator: shared inbox (all / awaiting support / awaiting customer / resolved / closed), unread filter, search, bounded
  keyset pagination, plain queue counts, detail with customer identity and a safe order context, reply, resolve / close /
  reopen, shared read state, nav badge. Every sensitive action writes an audit event in the same transaction.
* Integrity: server-derived authorship, append-only messages (trigger), gapless per-conversation sequence, cursor read state,
  author-scoped idempotency with payload hash.
* Notifications: `SUPPORT_MESSAGE_RECEIVED`, `SUPPORT_REPLY_RECEIVED`, `SUPPORT_STATUS_CHANGED`.
* Rate limits for create, administrator reply, status change and mark-read.
* Rollback script, retention proposal, future AI hand-off boundary (documented, not implemented).

## 4. Changed files

Relative to the baseline commit (this file is also new):

- `CHECKPOINT_PHASE8.md` (new)
- `README.md`
- `app/(root)/account/layout.tsx`
- `app/(root)/account/support/[id]/page.tsx` (new)
- `app/(root)/account/support/new/page.tsx` (new)
- `app/(root)/account/support/page.tsx`
- `app/(root)/admin/support/[id]/page.tsx`
- `app/(root)/admin/support/page.tsx`
- `app/api/support/admin/conversations/[id]/route.ts`
- `app/api/support/admin/conversations/route.ts`
- `app/api/support/conversation/[id]/route.ts` (new)
- `app/api/support/conversation/route.ts`
- `components/admin/admin-support-detail.tsx` (removed)
- `components/admin/admin-support-list.tsx` (removed)
- `components/admin/support-nav-badge.tsx`
- `components/support/customer-support-badge.tsx` (new)
- `components/support/customer-support-panel.tsx` (removed)
- `components/support/new-support-request-form.tsx` (new)
- `components/support/support-message-list.tsx` (removed)
- `components/support/support-status-actions.tsx` (new)
- `components/support/support-status-badge.tsx` (new)
- `components/support/support-thread.tsx` (new)
- `components/support/use-visible-polling.ts` (new)
- `docs/architecture.md`
- `docs/customer-support.md` (new)
- `docs/notifications.md`
- `docs/release-checklist.md`
- `docs/release-readiness.md`
- `docs/roadmap.md`
- `lib/actions/support.actions.ts`
- `lib/admin/audit.ts`
- `lib/enum-labels.ts`
- `lib/i18n-dictionaries/ar.ts`
- `lib/i18n-dictionaries/en.ts`
- `lib/notifications/constants.ts`
- `lib/notifications/definitions.ts`
- `lib/notifications/events.ts`
- `lib/notifications/render.ts`
- `lib/rate-limit.ts`
- `lib/support.ts`
- `lib/support/client.ts` (new)
- `lib/support/cursor.ts` (new)
- `lib/support/http.ts` (new)
- `lib/support/model.ts` (new)
- `lib/support/payload.ts` (new)
- `lib/support/queries.ts` (new)
- `lib/support/service.ts` (new)
- `lib/support/state-machine.ts` (new)
- `lib/support/validation.ts` (new)
- `lib/validators.ts`
- `prisma/migrations/20261217090000_support_types/migration.sql` (new)
- `prisma/migrations/20261217091000_support_customer_conversations/migration.sql` (new)
- `prisma/schema.prisma`
- `scripts/phase8-support-rollback.sql` (new)
- `tests/checkout-4e-guards.test.ts`
- `tests/helpers/phase8-db.ts` (new)
- `tests/i18n.test.ts`
- `tests/integration/address-migration-db.test.ts`
- `tests/integration/address-rollout-db.test.ts`
- `tests/integration/support-admin-db.test.ts` (new)
- `tests/integration/support-customer-db.test.ts` (new)
- `tests/integration/support-db.test.ts` (removed)
- `tests/integration/support-integrity-db.test.ts` (new)
- `tests/integration/support-security-db.test.ts` (new)
- `tests/support-phase8.test.ts` (new)

Removed with replacements: the four old UI components (`customer-support-panel`, `support-message-list`, `admin-support-detail`,
`admin-support-list`) are replaced by `components/support/*`; `tests/integration/support-db.test.ts` (one test, written for the
one-conversation-per-customer model) is replaced by the four new integration suites, see section 14.

## 5. Schema and migrations

Two additive migrations; no existing migration was edited: `20261217090000_support_types` (enum values) and
`20261217091000_support_customer_conversations` (columns, backfill, indexes, CHECK constraints, append-only trigger, replaced
`Notification` CHECKs). Details, index list and the rollback procedure: `docs/customer-support.md` section 14.
Rollback: `scripts/phase8-support-rollback.sql`, rehearsed twice on scratch databases (the second time after the last schema
change): it refused and changed nothing when 20,000 customers had several conversations; on a fixture it kept all messages,
restored the legacy counters and `readAt` flags exactly, removed every Phase 8 object, and left a schema equal to the Phase 7
baseline except the added enum values (PostgreSQL cannot remove enum values). A fresh replay of all 23 migrations succeeded.
Prisma client regenerated. **`prisma migrate diff` / `migrate deploy` could not run in this environment** (the schema engine
cannot be downloaded; a failing stub lets `generate`/`validate` work offline); this check is not claimed.

## 6. Lifecycle

`OPEN`, `WAITING_FOR_CUSTOMER`, `RESOLVED`, `CLOSED`; all transitions live in `lib/support/state-machine.ts` and are enforced in
the service under a row lock. The customer reopens only `RESOLVED`; `CLOSED` is never reopened by a customer; an administrator
reopens explicitly. Table in `docs/customer-support.md` section 3.

## 7. Idempotency design

UUID key per operation, scoped to the author, plus a SHA-256 payload hash: same key and content returns the original, same key
and different content returns `IDEMPOTENCY_CONFLICT`. Creation is serialised by a transaction advisory lock; replies by
`SELECT ... FOR UPDATE` on the conversation; the sequence is unique by constraint; a unique-violation race is re-run once.
Proven against PostgreSQL including concurrent sends. Mutation check: removing `FOR UPDATE` makes two integrity tests fail.

## 8. Security evidence

* Ownership is enforced in the service: customer A cannot read, reply to or mark-read customer B's conversation; foreign,
  missing and malformed ids give an identical answer (not-found page; API `404 Not found` with an identical body).
  Mutation check: removing the ownership check makes three security tests fail.
* Administrator access re-reads the role from the database on every page, API and action; a demoted administrator with a valid
  session is refused; the tests deliberately give every session an `ADMIN` claim to prove the database decides.
* Related order must be the customer's own; administrators see a safe order subset only (no address, phone or provider reference).
* Plain-text rendering only (source guard forbids HTML injection APIs; the browser test showed `<script>` and `<img onerror>`
  as text and nothing executed). No message text in logs, notifications or audit metadata. DTOs are allow-lists.
* Defect found by the tests and fixed: **Prisma `contains` passes `%` and `_` to `ILIKE` unescaped**, so searching `%` matched
  every conversation; `escapeLike` is applied to every search filter and a regression test covers it.
* Server Actions authorize themselves, rate-limit before parsing and return stable error codes, never internals.

## 9. Notification integration

Three types through the Phase 7 service, written in the business transaction with stable identity tied to the persisted message
id (or the audit event id for status changes), no message content in parameters, rollback with a retryable error on failure,
nothing on reads. The Phase 7 architecture guard (only `events.ts` may reach the service) failed on the first full run because
the support service imported the emitters directly; the fix was three `notifySupport*` functions in `events.ts`, not a
weakened test. A support message about a refund changes nothing about any refund.

## 10. Rate limiting

Create 5/hour, customer message 10/min (existing), administrator reply 30/min, status change 30/min, mark-read 120/min; keyed
by user id, never by forwarded headers. In-memory per instance: the multi-instance limitation is documented, no Redis and no paid
service was added.

## 11. Retention

Existing foreign-key behaviour is preserved and nothing deletes support data. A proposal (fixed period, deletion after a dry
run, erasure handling, operator-run purge) is written in `docs/customer-support.md` section 13 and is **an owner decision**.

## 12. UI and accessibility

English and Arabic (RTL mirrored), responsive, existing design system only. Labelled form controls, error summary that takes
focus, field errors tied by `aria-invalid`, polite live region for new messages, visible keyboard focus, Ctrl/Cmd+Enter to
send, draft preserved on failure, bounded lists, visible-tab polling (thread 15 s, badge 60 s). Real-device and screen-reader
testing were not done.

## 13. Browser QA

Chromium (Playwright) against the **production build** and a disposable PostgreSQL database seeded with two customers and an
administrator; no live external service. **181 checks, 181 pass**, 0 page errors.

* Flows (61): empty state, published hours unchanged and no response-time promise, validation errors with focus on the summary,
  own-orders-only selector, draft survives a reload, double click creates one conversation, no automatic reply, literal markup,
  admin inbox and detail with safe order context, reply stored once and audited without text, customer receives the reply by
  polling (without reload, within the polling interval), read cursor and unread state, notification links for both audiences,
  offline send keeps the draft and the retry stores exactly one message, resolve / customer reopen / close / explicit reopen,
  isolation (another customer, random and malformed ids, regular user on admin page and APIs, anonymous), pagination with
  24 and 25 conversations without duplicates, `%` searched literally, XSS strings shown as text.
* Matrix (120): English and Arabic x 1280, 820 and 360 px x five pages (customer list, new form, thread, admin inbox, admin
  detail): no horizontal overflow, correct document direction, language, mirrored bubble alignment, no overflowing bubble with a
  303-character unbroken message; keyboard tab order and visible focus on the form, labelled controls, polite live region.
* Defects found by QA were in the test script (waiting for streamed content, the route announcer's `role="alert"`, a generic
  submit selector), not in the product; no product defect was found by browser QA. Screenshots were reviewed and are not shipped.
* **Observations, not caused by Phase 8:** the production build logs about three Content-Security-Policy console messages per
  page load (inline script/style) on every page including `/`, `/shop` and `/auth/signin`; anonymous API calls receive the
  existing proxy's 307 redirect to sign-in (the route's own 401 is defence in depth); page-level not-found responses carry HTTP
  200 once the app-wide loading page has streamed. All three are listed for Phase 9.
* The QA build needed `NEXT_PUBLIC_APP_URL` to be an HTTPS URL (the production environment guard); a placeholder HTTPS URL was
  used and the guard was not changed.

## 14. Test commands and exact results

```
source env (DATABASE_URL, TEST_DATABASE_URL = a PostgreSQL 16 database built only by replaying all 23 migrations,
            AUTH_SECRET, NODE_ENV=test); SEED_PASSWORD set; single run, not sharded
npm test                       -> tests 1471, suites 306, pass 1471, fail 0, cancelled 0, skipped 0; no "not ok"
npm test  (no database vars)   -> tests 963, suites 237, pass 957, fail 0, skipped 6 (explicit skip reasons); no "not ok"
each Phase 8 integration file  -> 10 tests, 10 pass, 0 skipped (customer, admin, security, integrity)
npx tsc --noEmit               -> exit 0
npx eslint                     -> exit 0, no output
npx prisma validate / generate -> valid / generated (stub schema engine, see section 5)
NEXT_PUBLIC_APP_URL=https://... npx next build -> exit 0; the five support pages and four support API routes are listed
```

Count reconciliation: 1400 (baseline) - 1 (removed legacy test) + 32 (unit and source guards, `tests/support-phase8.test.ts`) +
40 (four integration suites) = 1471. Without a database: 932 + 32 - 1 (the removed test was a skipped one) = 963.
Totals are not hard-coded anywhere. The only existing tests edited:

* `tests/checkout-4e-guards.test.ts`, `tests/integration/address-migration-db.test.ts`, `tests/integration/address-rollout-db.test.ts`:
  the pinned list of migrations after Phase 4D gains the two Phase 8 folders (earlier phases appended theirs the same way);
  anything else after 4D still fails.
* `tests/i18n.test.ts`: the enum-label group map gains `SupportCategory` (the test still demands a label for every enum value).
* `tests/integration/support-db.test.ts` removed: its single test asserted one conversation per customer and the denormalised
  counters, which Phase 8 deliberately replaces; ownership isolation, independent read state and reopening are covered by the
  new security, customer and admin suites.

Mutation checks (a test is only as good as its ability to fail): dropping the ownership check fails 3 security tests; removing
the conversation row lock fails 2 integrity tests; both were reverted and the files compared byte for byte.

## 15. Performance

Scratch database with 100,000 conversations and 230,206 messages, real query functions, median of 30 runs: administrator inbox
1.5 to 1.6 ms (first page of every view) and 1.4 ms at page 42, subject search 5.2 ms, queue counts 8.0 ms, unread badges
0.2 to 0.3 ms, customer list 0.7 ms, thread 1.3 ms, poll 0.5 ms, administrator thread 2.0 ms; **customer name/e-mail substring
search 92.8 ms** (documented limitation, remedy `pg_trgm`). Measuring found that the default inbox did a sequential scan and
sort (22 ms); an index on `(lastMessageAt DESC, id DESC)` was added to the Phase 8 migration, the schema and the rollback
script, and the plan became an index-only scan. These are local, single-user timings on synthetic data, not production load tests.

## 16. Status by category

**Implemented and verified**: everything in sections 3 to 15.
**Implemented but externally unverified**: behaviour on production-sized real data and under concurrent production load (measured
only on synthetic rows); `prisma migrate diff` (needs the real schema engine); assistive-technology and real-device behaviour;
production-build Content-Security-Policy review.
**Deferred**: attachments; internal administrator notes; assignment and per-administrator read state; retention purge and
auto-closing (need a scheduler); email/SMS/push for replies; trigram index for name/e-mail search.
**Blocked by the environment**: real Prisma schema engine (`migrate diff`/`migrate deploy`); real Paymob sandbox (not part of this phase).
**Owner decisions**: `docs/customer-support.md` section 19.

## 17. Owner decisions needed

Retention period and erasure/legal-hold policy; internal notes; auto-close of resolved conversations; per-administrator read
state and assignment; a cap on active conversations per customer; attachments and an email channel; the human hand-off policy
for a future AI assistant.

## 18. Remaining blockers

None for the in-app scope. Before launch: decide retention and who runs it; run `prisma migrate diff` and a migration rehearsal
on production-like data; decide the shared rate-limit store if more than one instance will run; carry over the Paymob sandbox
evidence from Phases 5 and 6.

## 19. Track B and Track C compatibility

No AI file, AI route, AI migration, quota/session service or provider code was touched, and this baseline contains none. A guard
test fails if any `Support*` model gains a relation to an `Ai*` model (or the reverse) or if `lib/support` imports AI code. The
three public AI routes and the protections on private routes are covered by the unchanged `public-ai-routes` and `admin-guard`
tests, which pass. Phase 9 needs are listed in `docs/customer-support.md` section 18.

## 20. Process notes

* During setup the sandbox environment was printed once by mistake; nothing from it was written to any file or deliverable.
* The browser QA and performance tooling lived temporarily in the working tree and was removed before the final verification and
  before packaging; it is not part of the deliverable.

## 21. Deliverables

`Nexora_PHASE8_checkpoint.zip` (working tree plus `.git`; no `node_modules`, `.next`, `.env`, secrets or dumps),
`Nexora_PHASE8.bundle`, `SHA256SUMS_PHASE8.txt` (hashes of those two files and of this document). The final names and hashes are
in the delivery message and in `SHA256SUMS_PHASE8.txt`; a hash cannot be written inside the archive it describes.
