# Nexora V1 release verification matrix

Record the environment, operator, timestamp, and evidence for every external
run; do not infer an infrastructure pass from a unit test.

## Automated code gate

```bash
npm ci
npm test
npm run lint
npm run typecheck
DATABASE_URL="postgresql://..." npx prisma validate
DATABASE_URL="postgresql://..." npx prisma generate
npm run build
git diff --check
```

## PostgreSQL integration

Against disposable PostgreSQL, apply `npx prisma migrate deploy`, then run
`TEST_DATABASE_URL="postgresql://..." npm test`. Prove order/item/payment
persistence, coupon claims, inventory audit rows, payment-event deduplication,
and concurrent claims for the last stock unit. One claim must succeed, one must
fail, and stock must remain zero. Never use `migrate dev` or rewrite applied
migrations in production.

## Phase 6 admin and reconciliation

- Before deploying, take a database backup and run `prisma migrate deploy`; confirm the
  `20261213090000_payment_reconciliation_and_refunds` migration applied and that any pre-existing `REFUND_REPORTED` events appear
  as reconciliation cases (open `/admin/payments/reconciliation`).
- As an administrator: open a case, start review, record a refund you verified in the Paymob dashboard, resolve the case; confirm
  the payment status, the dashboard net collected figure and the audit trail on the case page.
- As a customer and as a demoted administrator: confirm `/admin/*` shows no data.
- Phase 6 never moves money. Refund the customer in the Paymob dashboard first, then record it.
- Phase 6.1: before deploying, `prisma migrate deploy` must also apply `20261215090000_refund_recording_operations` and
  `20261215091000_reconciliation_note_checks`. The second one stops with a count if any closed case or manual link has no note, or
  any refund record has a blank reason or reference; fix those rows by hand (never by guessing text) and run it again.
- Phase 6.1: on a payment page, **Start recording a refund** must open the form; reload must keep the same form; after saving, a
  reload must offer no form until **Start recording a refund** is clicked again.
- Phase 6.1 sandbox checks (still outstanding): with a real Paymob sandbox, perform one full and two partial refunds and record
  what callbacks arrive (own id? parent flag? retries?); compare with `docs/payment-reconciliation.md` section 12.3.

## Phase 7 notifications

- Before deploying, take a database backup and run `prisma migrate deploy`; confirm `20261216090000_notification_types` and
  `20261216091000_notification_infrastructure` applied. Existing admin `NEW_ORDER` notifications must still be listed, with their
  read state, in `/admin/notifications`.
- Run `prisma migrate diff` on a machine that can download the schema engine; it may mention the partial index and `CHECK`
  constraints (not modelled by Prisma), nothing else.
- As a customer: place a COD order (bell shows “order placed”); as an administrator: the bell shows the new order, change its
  status, and the customer's bell updates within a minute. Switch to Arabic and confirm RTL layout and Arabic text.
- Simulate (never with a real card) a signed PAID callback: exactly one “payment confirmed”; redeliver it: still one.
- A provider-reported refund must produce an administrator alert **without an amount** and nothing for the customer; only a
  recorded refund produces the customer message, with the recorded amount.
- As a customer and as a demoted administrator: `/admin/notifications` shows the not-found page and `/api/admin/notifications` returns 403.
- Decide and document who runs `npm run notifications:purge` (dry run first, `--confirm` to delete). Nothing runs it automatically.
- Not covered by any automated check: real email/SMS/push (none exist), and notification behaviour under a real Paymob sandbox.

## Phase 8 customer support

- Before deploying, take a database backup and run `prisma migrate deploy`; confirm `20261217090000_support_types` and
  `20261217091000_support_customer_conversations` applied. Existing conversations must still open, with their messages in order
  and their read state preserved.
- Run `prisma migrate diff` on a machine that can download the schema engine; it must not propose dropping the partial
  indexes, the `CHECK` constraints or the `SupportMessage_append_only` trigger (not modelled by Prisma).
- Know the rollback: `scripts/phase8-support-rollback.sql` (refuses if any customer has more than one conversation); see
  `docs/customer-support.md` section 14.
- As a customer: create a request with and without a related order, double-click the send button (one conversation), reply,
  reload with a half-written draft (draft restored). As an administrator: the inbox shows it as new with the nav badge, open it
  (badge clears), reply, resolve, close, reopen. The customer's bell and `/account/support` update within about a minute.
- Switch to Arabic and confirm RTL layout, mirrored message alignment and Arabic text on the list, form, thread and admin pages.
- As another customer and as a regular user: a foreign or malformed conversation id shows the not-found page, the support API
  returns `404 Not found` with the same body for foreign and missing ids, and `/admin/support` plus both admin support APIs are denied.
- Confirm nothing writes a message the administrator did not type (no automatic reply) and that the published support hours
  are unchanged.
- Decide the retention policy and who runs it, the multi-instance rate-limit store, and whether auto-closing resolved
  conversations is wanted (`docs/customer-support.md` sections 13, 18, 19). Nothing deletes support data automatically.
- Not covered by any automated check: real email/SMS channels (none exist), assistive-technology and real-device testing, and a
  production-build Content-Security-Policy review.

## Customer and admin browser E2E

Status after Phase 9 (details: `docs/phase9-browser-qa.md`).

- [x] Page loads, CSP, console and page errors on 32 pages as anonymous / customer / admin (production build, HTTPS). 0 violations.
- [x] 320-1440 px in Arabic and English, no horizontal overflow, `lang`/`dir` correct (storefront, customer, admin).
- [x] Automated accessibility (axe WCAG A/AA) at 375 and 1280 px, with a negative control. 0 violations after fixes.
- [x] Users can read only their own orders and support threads; non-admins and unauthenticated users cannot read admin data, including the RSC payload (positive control included).
- [ ] Home → category/search → active product → exact variant → cart → checkout → order, through the UI. **NOT_TESTED** (automated tests only).
- [ ] Saved addresses, default preselection, switching, opt-in save, edited-for-this-order notice, two-tab address delete. **NOT_TESTED in a browser.**
- [ ] Stale price/cart, out-of-stock, invalid/expired coupon, COD and Paymob through the UI. **NOT_TESTED in a browser / Paymob BLOCKED.**
- [ ] Keyboard-only pass, visible focus, reduced motion, touch targets, VoiceOver/NVDA/TalkBack. **NOT_TESTED.**
- [ ] Real devices (matrix in `docs/phase9-browser-qa.md` §4). **BLOCKED.**
- [ ] Google Maps with a real key: load, drag, click, geocode, race conditions, mobile, CSP hosts. **BLOCKED.**

## Paymob sandbox

- Confirm Payment Intention fields and hosted checkout against current official
  merchant documentation and the configured EGP sandbox integration.
- Complete success, failure, browser refresh, and retry attempts on one order.
- Send valid, invalid, modified, missing-HMAC, oversized, wrong-content-type,
  duplicate, and late-success callbacks to the webhook.
- Verify only an authenticated callback changes state and duplicates cause no
  side effects. Refunds stay disabled until the merchant contract is proven.
- Run the full ten-step sandbox checklist in `docs/paymob.md` ("Sandbox evidence still required") and record the evidence. As of
  Phase 5 **none of it has been performed**; the automated tests simulate Paymob and are not a substitute.
- Confirm the integration's processed-callback and response-callback URLs in the Paymob dashboard (Nexora does not send them per
  request), and that the keys and integration id are of the same mode.
- Abandon a hosted checkout and record whether Paymob sends a callback, how long the intention stays payable, and what the
  "Continue to Paymob payment" link shows afterwards.
- Void and partially/fully refund a sandbox transaction; record exactly which callbacks arrive (`has_parent_transaction`, `is_refunded`,
  `is_voided`, `refunded_amount_cents`, whether a child and a re-sent original both come) and confirm the outcome in `docs/paymob.md`: the
  payment keeps its status, a `refund_reported` / `child_transaction` entry is logged, nothing is classified full or partial. **Nothing about
  real refund callbacks has been verified yet.**
- Confirm the callback's `integration_id` equals `PAYMOB_INTEGRATION_ID` (otherwise every real payment is logged `integration_mismatch`
  and no order is confirmed).
- Void an unpaid sandbox transaction and confirm the order page explains the cancellation and offers no Retry; open
  `/payment/paymob/return` without a query string and confirm it lands on the order list.
- Confirm the callback `amount_cents` always equals the order total in the sandbox (the processor refuses a `PAID` event that
  does not).
- Search production logs for `commerce.payment.reconciliation_required`; every occurrence needs a manual reconciliation/refund. Reasons:
  `unknown_payment`, `refund_reported`, `integration_mismatch`, `child_transaction`, `amount_mismatch`, `currency_mismatch`,
  `transition_not_allowed`, `already_collected`, `second_collection`, `second_collection_race`. These exist only in logs (no table), so
  retain and alert on them.

## Phase 9 gates

Run in this order on the release candidate (`docs/phase9-operational-readiness.md` §2):

- [ ] `npm ci`; `prisma generate`; **official** `prisma migrate deploy` on an empty database, then `prisma migrate diff --exit-code` (**BLOCKED** where the engine is unreachable).
- [ ] `tsc --noEmit`, `eslint`, `npm test` including PostgreSQL integration, production `build`.
- [ ] `npm audit`: no Critical; every High/Moderate triaged in `docs/phase9-dependency-audit.md`.
- [ ] Smoke on the production build: anonymous `GET /api/notifications` = **401 JSON**; missing product = **404**; `/admin` as a customer = **404**; `/robots.txt`, sitemap, sign-in.
- [ ] Browser sweep (`scripts/phase9-qa/sweep.mjs`): 0 CSP violations.
- [ ] A **verified backup** exists and a restore was rehearsed before the first real order (owner decision #21).
- [ ] Topology decided; if serverless or more than one instance, a shared rate-limit store is in place (owner decision #12).
- [ ] `PAYMENT_PROVIDER=COD` unless the Paymob sandbox checklist below is complete (owner decision #13).
- [ ] `scripts/ops-health-queries.sql` run read-only; alerts configured for the signals in operational readiness §5.
- [ ] `ALLOW_PRODUCTION_SEED`, `ALLOW_DEV_DATA_CLEANUP`, `ALLOW_DEV_CATALOG_RESET`, `SEED_PASSWORD`, `TEST_DATABASE_URL`, `PRISMA_SCHEMA_ENGINE_BINARY` are **unset** in production.

## Release and rollback

- Confirm HTTPS, CSP/HSTS, canonical URL, robots, sitemap, and secret handling.
- Confirm structured logs contain stable references but no secrets or payloads.
- Back up PostgreSQL (and keep that pre-migration dump for 30 days), deploy the tested artifact, run smoke checks, and monitor
  auth, checkout, webhook, and inventory errors. Migrations remain forward-only;
  database correction requires a new reviewed migration.
