# Phase 9 operational readiness

Nothing here was deployed, and no production service, credential, database or customer record was touched. Where a procedure was rehearsed it was
rehearsed on disposable PostgreSQL databases (`docs/phase9-database-verification.md`).

## 1. Environment variable inventory

Source of truth: `lib/env.ts` (zod, fails fast at first import), plus variables read directly from `process.env`. "Rebuild" = a value inlined into the client
bundle at build time (`NEXT_PUBLIC_*`): changing it requires a new build. Everything else is read at process start: restart, no rebuild. **No value is
printed in this document.**

| Variable | Req. | Side | Validation | Feature / notes | Rebuild? |
|---|---|---|---|---|---|
| `DATABASE_URL` | **yes** | server | must start `postgres://` or `postgresql://` | all data; pooled connection string recommended on serverless | restart |
| `NODE_ENV` | platform | both | `development`/`production`/`test`, default `development` | `production` enables HSTS, `Secure` cookies and the production checks below | n/a |
| `AUTH_SECRET` | **yes outside development** | server | non-empty | signs/encrypts Auth.js JWT + cookies. **Rotating logs every user out.** Never reuse across environments | restart |
| `AUTH_TRUST_HOST` | when behind a proxy | server | `"true"`/`"false"` | needed so Auth.js trusts the forwarded host | restart |
| `NEXT_PUBLIC_APP_URL` | **yes in production** | **public** | URL; **production must be public HTTPS, not localhost** | canonical URLs, `metadataBase`, sitemap, robots (verified: not used to build Paymob return URLs). Default `http://localhost:3000` | **rebuild** |
| `NEXT_PUBLIC_APP_NAME`, `NEXT_PUBLIC_APP_DESCRIPTION` | optional | public | none (read directly) | branding/metadata | **rebuild** |
| `LATEST_PRODUCTS_LIMIT` | optional | server | positive int, default 4 | homepage "latest products" count | restart |
| `CLOUDINARY_CLOUD_NAME` | for image upload | server | non-empty if set | admin product images. **Missing → the upload request throws at request time, not at startup** | restart |
| `CLOUDINARY_UPLOAD_PRESET` | one of preset or key+secret | server | **not in `env.ts`** (read directly in `app/api/admin/products/images/route.ts`) | unsigned upload preset | restart |
| `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | with the above | server | non-empty if set | signed uploads | restart |
| `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` | optional | **public** | **not validated**; empty ⇒ no-key fallback | checkout/address map picker. A browser key is public by nature: restrict it by HTTP referrer and to the Maps JavaScript + Geocoding APIs in the Google console | **rebuild** |
| `PAYMENT_PROVIDER` | optional | server | `COD` (default) or `PAYMOB` | `PAYMOB` makes the four Paymob keys mandatory | restart |
| `PAYMOB_BASE_URL` | optional | server | URL, **must be HTTPS when PAYMOB**; default `https://accept.paymob.com` | credentials are sent here | restart |
| `PAYMOB_SECRET_KEY`, `PAYMOB_PUBLIC_KEY`, `PAYMOB_HMAC_SECRET`, `PAYMOB_INTEGRATION_ID` | required iff `PAYMOB` | server | non-empty; integration id positive int | hosted checkout creation and webhook HMAC | restart |
| `ALLOW_PRODUCTION_SEED`, `SEED_PASSWORD` | **must be unset in production** | server | read by `db/seed.ts` | seeding refuses `NODE_ENV=production` without the flag | n/a |
| `ALLOW_DEV_DATA_CLEANUP`, `ALLOW_DEV_CATALOG_RESET` | **must be unset in production** | server | read by dev scripts | destructive dev-only guards; not in `.env.example` | n/a |
| `TEST_DATABASE_URL` | tests only | server | none | integration tests; **never point at real data** | n/a |
| `PRISMA_SCHEMA_ENGINE_BINARY` | tooling only | tooling | none | used in Phase 9 only to stub an unreachable download; must **not** be set in a release pipeline | n/a |

Production validation matrix (executed, `scripts/phase9-qa/env-validation-probe.cjs`): missing `AUTH_SECRET` → rejected; `http://localhost` or plain-`http` app URL →
rejected; `PAYMOB` without credentials → rejected (all four named); Paymob with `http://` base URL → rejected; non-PostgreSQL `DATABASE_URL` → rejected; valid COD and
valid Paymob configurations → accepted.
Gaps: `CLOUDINARY_UPLOAD_PRESET`, the Maps key and the two `NEXT_PUBLIC_APP_*` strings are not in the schema (no startup check); a missing Cloudinary setting only fails on first upload.

SEO/canonical (verified live): `robots.txt` allows `/`, `/search`, `/product/` and disallows `/account/`, `/admin/`, `/checkout`, `/order/`, `/api/`, with an absolute sitemap URL;
`sitemap.xml` lists only public URLs (10 in the test data, none private); canonical URLs use `NEXT_PUBLIC_APP_URL`. Pages under `/auth/*` and `/cart` carry no canonical and no
`robots` meta in the HTML (they are not in the sitemap and `Disallow` covers account/checkout); adding `noindex` to sign-in/cart is optional.

## 2. Release pipeline (do not skip, in this order)
1. `npm ci` (lockfile reproducible; verified). 2. `npx prisma generate`. 3. `npx prisma migrate deploy` against the **target** database **after a verified backup**, with the **official** engine.
4. `npx prisma migrate diff --exit-code` from migrations to `schema.prisma` (expect clean after Phase 9). 5. `npm test` (PostgreSQL integration tests need `TEST_DATABASE_URL` pointing at a scratch DB), `npx tsc --noEmit`, `npx eslint`.
6. `npm run build`. 7. Smoke: `/`, `/robots.txt`, sign-in, an anonymous `GET /api/notifications` must return **401 JSON**, a missing product must return **404**. 8. Run `scripts/ops-health-queries.sql` read-only.
Order for application vs schema: migrations are additive in Phase 9 (none were added), so the previous build keeps working against a database that already has the newer schema, except the Phase 8
migrations, which change support semantics (see rollback in `docs/customer-support.md`).

## 3. Backup, restore and recovery
**Rehearsed (disposable):** `pg_dump -Fc` → `pg_restore --exit-on-error` into a separate database: all row counts, content hashes and (modulo one re-parenthesised CHECK) the schema identical; the production build ran against the restored copy.
**Not measured:** restore time/size at production scale; managed-provider PITR.

Recommendation (to be adapted to the provider; **OWNER/INFRASTRUCTURE**):
* **Frequency:** continuous WAL/PITR if the provider offers it; otherwise a daily logical dump plus a dump taken immediately **before every migration deploy**.
* **Retention proposal:** 7 daily, 4 weekly, 3 monthly, pre-migration dumps kept 30 days. Retention interacts with erasure requests (see owner decisions §3): a backup retains deleted data until it expires.
* **Storage:** encrypted, in a different account/region from the database; the dump contains PII and payment metadata. Test-restore monthly (`scripts/phase9-qa/db-rehearsal.sh` shows the checks to automate).
* **Restore procedure:** (1) stop writes (maintenance/scale to zero); (2) create an empty database; (3) `pg_restore --no-owner --exit-on-error -d NEW dump`; (4) verify counts and run `scripts/ops-health-queries.sql`; (5) point `DATABASE_URL` at it and restart; (6) reconcile payments received between the backup and the incident using Paymob's portal (§4).
* **Rollback limits:** a **schema** rollback is only provided for Phase 8 (`scripts/phase8-support-rollback.sql`, refuses if a customer has >1 conversation, leaves added enum values). Everything else is **roll forward** with a new additive migration; never edit an applied migration (`tests/migration-immutability-phase9.test.ts` enforces this for the 23 existing ones).
* **Responsibilities (suggested):** owner approves restore and customer communication; engineer executes and verifies; whoever holds the Paymob merchant account reconciles money.

## 4. Payments and financial integrity (Workstream E)

**Automated evidence (existing, all passing; 381 payment-related test cases in 57 files, real PostgreSQL where marked):** HMAC valid/invalid/missing; duplicate callbacks and
idempotency; late and out-of-order callbacks versus refunds (`refund-webhook-race-db`: a callback delivered BEFORE, DURING and in parallel with a refund); amount and currency mismatch → held as a reconciliation case, never applied; wrong integration id;
oversized payload and wrong `Content-Type` (415 before reading the body); callback for another customer's order; second collection (database partial unique index
`Payment_order_single_paid_collection` plus race handling); COD collection; refund recording under a server-issued operation key; no secrets or payloads in logs; modules holding secrets are server-only.
**A late successful callback cannot overwrite a refund state, and duplicates cannot create duplicate side effects** (tests named for exactly these orderings, including a concurrent run).

**Real-provider evidence:** **Paymob sandbox NOT performed (BLOCKED)**: no sandbox credentials or merchant access. All of the above uses callbacks **signed by the test itself**, so it proves
Nexora's handling, not Paymob's real payload shapes, field names, timing or redelivery behaviour. Required to close: a Paymob sandbox merchant with an integration id, secret/public key and HMAC secret;
then run the checklist in `docs/paymob.md` ("Sandbox evidence still required"): success, failure, retry, duplicate and late callbacks, abandoned hosted checkout, refund/void reporting. Use sandbox
test cards only; never a real card; never a real customer refund. **Release recommendation: ship with `PAYMENT_PROVIDER=COD` until this is done.**

**Operator alert (E3):** `commerce.payment.reconciliation_required` (`console.error`) is emitted when an *authenticated* provider event that moves money cannot be applied. Reason codes:
`unknown_payment`, `refund_reported`, `transition_not_allowed`, `already_collected`, `second_collection`, `amount_mismatch`, `currency_mismatch` (and `second_collection_race` from the unique-violation path).
Fields logged: `reason, provider, providerPaymentId, providerEventId, eventStatus, paymentId, orderId` only: never the callback payload, customer data or secrets. The same event also becomes a durable,
idempotent `PaymentReconciliationCase` (OPEN → UNDER_REVIEW → RESOLVED/DISMISSED) created in the same transaction, plus an administrator notification; if that insert fails the webhook answers 500 and Paymob redelivers.
**Runbook:** (1) alert or `scripts/ops-health-queries.sql` §3 shows OPEN cases; (2) open `/admin/payments/reconciliation`, find the case by `providerEventId`; (3) compare with the Paymob portal transaction;
(4) if money was collected for something Nexora did not record, link the case to the payment/order or refund it **in Paymob** (the app only records; it never moves money); (5) record the resolution note and close.
Suggested thresholds: any OPEN case older than 1 business day; any `second_collection*` immediately (the customer was charged twice).

## 5. Monitoring without a paid service
No external monitoring was added. Use platform log search for the two event names above and `error` level lines, and run `scripts/ops-health-queries.sql` (read-only, no PII) from cron or by hand:
support queue size and **oldest waiting hours** (§1), reconciliation cases and age (§3), payments `PENDING` > 2 h (§4: abandoned checkout or lost callback), notifications written in 24 h (§5: a sudden zero means notification
writes are failing, which would also be failing business transactions), orders per status (§7), stock (§8), connection states (§9), migration state (§10). Suggested alerts: awaiting-support oldest > 24 h; any
OPEN reconciliation case > 24 h; notifications 24 h = 0 while orders > 0; connections near `max_connections`.
Failed notification writes and failed support messages surface as 5xx responses (the whole transaction rolls back, by design); they are visible in platform error logs, not as a separate metric.
Not provided: uptime probing, external error reporting, tracing, alert routing; **OWNER_INPUT_REQUIRED** to choose and fund any of them.

## 6. Runbooks (first response)

| Situation | Symptom | Do |
|---|---|---|
| **Failed deployment** | new build 5xx / health smoke fails | redeploy the previous build; the database is unchanged unless a migration ran; if one did, see next row |
| **Migration failure** | `migrate deploy` error | **stop**; do not edit the migration; `_prisma_migrations` shows the failed row (`finished_at IS NULL`); restore from the pre-migration dump or apply a corrective additive migration after review; Prisma migrations are not auto-rolled back |
| **Payment reconciliation alert** | §4 | follow §4 |
| **Webhook failures** | Paymob shows failing deliveries; logs show 4xx/5xx from `/api/payments/paymob/webhook` | 400 = authentication/format failure (check `PAYMOB_HMAC_SECRET` and `PAYMOB_INTEGRATION_ID` match the portal); 503 = Paymob not configured; 500 = retryable, Paymob redelivers; check `PENDING` payments (§5 #4) |
| **Auth outage** | everyone signed out / cannot sign in | `AUTH_SECRET` changed or missing (all sessions invalid by design); `AUTH_TRUST_HOST`/`NEXT_PUBLIC_APP_URL` wrong host; database down (sign-in fails closed) |
| **Image service outage** | admin uploads fail; storefront images blank | storefront serves Cloudinary URLs stored in the database; uploads fail until Cloudinary recovers or config is fixed; no data loss |
| **Google Maps unavailable** | map does not load | checkout and the address form work without a pin (no-key fallback is the same path); do not disable the store |
| **Notification persistence failure** | orders/payments/support actions return 5xx together | notification insert is inside the transaction so the operation did not happen; fix the database (disk/locks), retry; no partial state exists |
| **Support queue backlog** | `ops-health-queries.sql` §1 oldest hours rising | triage `/admin/support` by "awaiting support"; staffing, not a technical fault |
| **Expired/rotated secrets** | Paymob 401/HMAC failures; Cloudinary 401; sign-in loops | rotate in the provider **and** the environment, restart; rotating `AUTH_SECRET` signs everyone out; `NEXT_PUBLIC_*` changes need a rebuild |
| **Rate-limit lock-outs** | customers blocked at login | limits are per process memory: a restart clears them; behind a proxy that does not set `x-forwarded-for` all clients share one bucket (see security review §8) |

## 7. Production-configuration checks (release candidate)
Verified on the production build: `NODE_ENV=production`; Secure/HttpOnly/SameSite=Lax prefixed cookies over HTTPS; HSTS + CSP + frame/referrer/permissions headers; `X-Powered-By` removed; production env validation fails fast;
no development-only provider path active (`PAYMENT_PROVIDER` defaults to `COD`); the three public AI routes are the only AI paths exempt from sign-in and no AI feature code exists in this tree; 404/401 statuses correct; sitemap/robots/canonical correct.
**Not verifiable here:** Vercel/project settings, domain/DNS/TLS certificate, HSTS preload submission, real environment values, CDN behaviour, Cloudinary/Google/Paymob live configuration.
