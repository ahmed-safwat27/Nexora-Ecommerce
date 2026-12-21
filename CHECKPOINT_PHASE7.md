# Checkpoint: Commerce Phase 7, Notifications

Branch `track-a/phase-7-notifications`, built on the baseline `Nexora_TRACKA_PUBLIC_AI_ROUTES_checkpoint.zip`
(SHA-256 `85b914acab2540348e23edeb05224f5ecf995acbd966e284f9c9f904fe51d95a`, verified). The git bundle named in the brief
(`57d966c6…677`) was not supplied, so the repository history starts at one baseline commit (`c17b77e`) created from that ZIP; Phase 7
is the commit(s) on top. Earlier checkpoint archives and `CHECKPOINT_*.md` files are unchanged. Design reference:
`docs/notifications.md`.

## 1. Audit findings (baseline)

Admin-only `NEW_ORDER` notifications existed: a model with a required `orderId`, a one-value enum, a unique
`(userId, orderId, type)`, an inline `createMany` in checkout, a 30 s full-list poll from the admin header, an admin-only bell.
There were no customer notifications, no preferences, no retention, no localization of notification text, no stock or payment
triggers, no low-stock threshold and no external channel. Baseline suite with PostgreSQL: 1350 tests, 1349 pass, 1 skipped
(the seed-admin test needs `SEED_PASSWORD`; environmental). The audit matrix is in `docs/notifications.md` section 2.

## 2. Reused functionality

`Notification` table and its rows (migrated in place, read state preserved), the admin role re-check pattern
(`getAdminActorId`), the audit trail, the order/payment/reconciliation/refund services (hooked, not rewritten), inventory
ledger identities, the shared i18n/formatters, the `DropdownMenu` primitives, `lib/rate-limit.ts`, the phase-6 test harness.

## 3. New functionality

Central typed notification service with 11 types; customer and administrator centers (header bells, `/account/notifications`,
`/admin/notifications`); eleven event triggers; stable per-event identity; one customer preference; bounded, keyset-paginated
reads with a capped unread count; EN/AR rendering from structured parameters; retention policy and a dry-run-first purge command.

## 4. Changed files

Modified, added or removed relative to the baseline commit (deleted: `lib/notifications.ts` (moved to
`lib/notifications/index.ts`), `components/admin/notification-bell.tsx`, `lib/hooks/use-admin-notifications.ts`; this file is also new):

- `README.md`
- `app/(root)/account/layout.tsx`
- `app/(root)/account/notifications/page.tsx`
- `app/(root)/admin/layout.tsx`
- `app/(root)/admin/notifications/page.tsx`
- `app/api/admin/notifications/route.ts`
- `app/api/admin/notifications/unread-count/route.ts`
- `app/api/notifications/route.ts`
- `app/api/notifications/unread-count/route.ts`
- `components/admin/admin-nav.tsx`
- `components/notifications/notification-bell.tsx`
- `components/notifications/notification-body.tsx`
- `components/notifications/notification-center.tsx`
- `components/notifications/notification-preferences-form.tsx`
- `components/shared/header/menu.tsx`
- `components/support/customer-support-panel.tsx`
- `docs/architecture.md`
- `docs/notifications.md`
- `docs/release-checklist.md`
- `docs/release-readiness.md`
- `docs/roadmap.md`
- `lib/actions/admin-operations.actions.ts`
- `lib/actions/admin.actions.ts`
- `lib/actions/customer-notification.actions.ts`
- `lib/actions/notification.actions.ts`
- `lib/actions/order.actions.ts`
- `lib/admin/inventory.ts`
- `lib/hooks/use-notification-feed.ts`
- `lib/i18n-dictionaries/ar.ts`
- `lib/i18n-dictionaries/en.ts`
- `lib/notifications/access.ts`
- `lib/notifications/action-core.ts`
- `lib/notifications/constants.ts`
- `lib/notifications/cursor.ts`
- `lib/notifications/definitions.ts`
- `lib/notifications/events.ts`
- `lib/notifications/http.ts`
- `lib/notifications/index.ts`
- `lib/notifications/render.ts`
- `lib/notifications/retention.ts`
- `lib/notifications/service.ts`
- `lib/payments/events.ts`
- `lib/payments/reconciliation.ts`
- `lib/payments/recorded-refunds.ts`
- `lib/rate-limit.ts`
- `package.json`
- `prisma/migrations/20261216090000_notification_types/migration.sql`
- `prisma/migrations/20261216091000_notification_infrastructure/migration.sql`
- `prisma/schema.prisma`
- `scripts/notifications-purge.ts`
- `tests/checkout-4e-guards.test.ts`
- `tests/checkout-replay-guards.test.ts`
- `tests/integration/address-migration-db.test.ts`
- `tests/integration/address-rollout-db.test.ts`
- `tests/integration/notifications-db.test.ts`
- `tests/integration/notifications-phase7-db.test.ts`
- `tests/integration/refund-recording-db.test.ts`
- `tests/notifications-phase7.test.ts`

Small incidental edits: `app/(root)/account/layout.tsx` and `app/(root)/admin/layout.tsx` gained `min-w-0` on the sidebar
(without it the sidebar navigation made both layouts scroll horizontally at 360 px, which browser QA showed also on existing
admin pages); `components/support/customer-support-panel.tsx` only has a comment path updated.

## 5. Schema and migrations

Two additive migrations; no existing migration edited. See `docs/notifications.md` section 13 (contents, rollback, the
`migrate diff` limitation). Verified: a fresh replay of all 21 migrations; an upgrade of a database containing a legacy
`NEW_ORDER` row (backfill correct, read state kept); five inconsistent-row probes rejected by the database.

## 6. Event types and triggers

Section 4 of `docs/notifications.md` (type, audience, trigger, essential or optional, link) and its list of deliberate non-events.

## 7. Customer/admin isolation

Stored audience tied to type by a `CHECK`; `(userId, audience)` on every query; session-derived customer recipient;
database-checked administrator recipient; separate routes/actions; client recipient/audience parameters rejected; IDOR,
cross-audience, demotion and session-role-claim tests (`docs/notifications.md` section 7).

## 8. Idempotency and transaction design

`dedupeKey` from verified events plus `UNIQUE(userId, dedupeKey)` and `ON CONFLICT DO NOTHING`; same-transaction emission;
conflicting-payload detection (first writer wins, logged). Verified with 8 concurrent identical emissions and 8 concurrent
identical checkouts: one row set.

## 9. Failure and retry behaviour

A notification failure rolls the business transaction back so the owner's retry (webhook redelivery, checkout replay) re-drives
it. Proven with an injected database failure for the webhook processor and for checkout. Consequence and alternative:
`docs/notifications.md` section 6 and owner decision 6.

## 10. UI and localization

`useNotificationFeed` (one poll loop per audience, abortable requests, optimistic updates with rollback), shared bell,
item, center and preferences components, RTL-safe classes, severity by icon plus text. 74 `notif*` keys in both languages.

## 11. Performance and cost

Count-only polling every 60 s while visible (the baseline polled the full list every 30 s). With ~200,000 rows: first page
0.1 ms, cursor page 0.05 ms, capped unread count 0.15 ms; purge of 49,900 rows 2.6 s. No new dependency, service or recurring cost.

## 12. Test commands and exact results

```
source env (DATABASE_URL, TEST_DATABASE_URL = local PostgreSQL 16, AUTH_SECRET, NODE_ENV=test); SEED_PASSWORD set
npm test                       -> tests 1400, pass 1400, fail 0, cancelled 0, skipped 0; no "not ok"
npm test  (no database vars)   -> tests 932, pass 925, fail 0, skipped 7 (explicit skip reasons); no "not ok"
npx tsc --noEmit               -> clean
npx eslint                     -> clean
npx prisma validate / generate -> OK (stub schema engine, see section 14)
NEXT_PUBLIC_APP_URL=https://… npx next build  -> success; the four notification routes and two pages are listed
```

New tests: `tests/notifications-phase7.test.ts` (unit/source guards) and `tests/integration/notifications-phase7-db.test.ts`
(PostgreSQL). Totals are not hard-coded anywhere. Legacy tests changed, and why (each preserves its original guarantee):

* `tests/integration/notifications-db.test.ts`: new required columns and the `(userId, dedupeKey)` unique replace
  `(userId, orderId, type)`; every assertion (one row per admin, duplicates rejected, independent read state, IDOR) is kept.
* `tests/integration/refund-recording-db.test.ts`: recording a refund now legitimately creates one customer `REFUND_RECORDED`
  notification. The before/after snapshot excludes that type, and the new assertions require exactly one per persisted refund
  record, addressed to the order's customer. “No other notification, no order/inventory/coupon/cart change” is unchanged.
* `address-migration-db`, `address-rollout-db`, `checkout-4e-guards`: the pinned list of migrations after Phase 4D gains the two
  Phase 7 migrations (earlier phases appended theirs the same way); anything else after 4D still fails.
* `checkout-replay-guards` (Phase 4F byte-identity of order creation): Phase 7 changed two places in `createOrder`. The test
  asserts each Phase 7 clause occurs exactly once, swaps them back to the baseline text, and hashes. The expected hash is
  **unchanged**, so every other byte is still proven identical.
* Two i18n tests forced my Arabic wording to match established translations (“Low stock”, “Try again”, “New order received”) and
  to keep “Nexora” in Latin script; the tests were not changed.

## 13. Browser QA

Chromium via Playwright on a disposable PostgreSQL database and a local dev server; fixtures seeded directly; no real Paymob
sandbox. 126 checks, 126 pass: English and Arabic (RTL), desktop 1280, tablet 820, mobile 360; both bells, dropdowns inside the
viewport, Escape and focus, full pages, mark one/all read, load more without duplicates, “99+” badge with 130 unread, empty
state, preferences, long product name wrapping, customer blocked from admin page (404) and API (403), recipient parameter
rejected, no page errors. Defects found and fixed by QA: an invalid menu label that crashed the dropdown, and 360 px horizontal
overflow of the account/admin layouts. Dev-mode Content-Security-Policy console messages about inline styles/scripts come from
the Next dev server on every page, including pages without Phase 7 code, and were filtered; a production-build CSP check is
Phase 9 work. Screenshots were reviewed but are not shipped.

## 14. External channels not implemented

Email, SMS, WhatsApp, push, browser push, third-party providers, WebSockets/SSE, queues, Redis: none built and none claimed.

## 15. Status by category

**Implemented and verified**: everything in sections 3 to 13 above.
**Implemented but externally unverified**: behaviour under a real Paymob sandbox (callbacks simulated, signed with a test secret);
behaviour on a production-sized dataset (measured at 200,000 synthetic rows); `prisma migrate diff` (needs the real schema engine,
which could not be downloaded here; replay plus manual comparison were used instead).
**Deferred**: scheduler for the purge; email/SMS/push; notification outbox; correction path for mistaken refund records (Phase 6.1 item).
**Blocked by the environment**: real schema engine, real Paymob sandbox.
**Owner decisions**: `docs/notifications.md` section 16.

## 16. Remaining blockers

None for the in-app scope. Before launch: confirm retention and who runs the purge; run `migrate diff`; Paymob sandbox evidence
(carried over from Phase 5/6).

## 17. Track B compatibility and Phase 8 dependencies

No AI file, AI route, AI migration, quota/session service or provider code was touched; the exact three public AI routes and the
protections on private routes are covered by the unchanged `public-ai-routes` and `admin-guard` tests. Phase 8 (Customer
Support) can add notification types through the extension points in `docs/notifications.md` section 15 and depends on nothing
else from this phase.

## 18. Deliverables

`Nexora_PHASE7_checkpoint.zip` (working tree plus `.git`; no `node_modules`, `.next`, `.env`, secrets or dumps),
`Nexora_PHASE7.bundle`, `SHA256SUMS_PHASE7.txt` (hashes of those two files and of this document). The final names and hashes are
in the delivery message and in `SHA256SUMS_PHASE7.txt`; a hash cannot be written inside the archive it describes.
