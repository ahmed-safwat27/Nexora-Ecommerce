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

## Customer and admin browser E2E

- Home → category/search → active product → exact variant → cart → checkout.
- Cover stale price/cart, out-of-stock, invalid/expired coupon, COD, and Paymob.
- Check 320, 375, 768, 1024, and 1440+ CSS pixels, keyboard navigation,
  visible focus, reduced motion, and an automated accessibility scan.
- Prove users can read only their own orders; normal and unauthenticated users
  cannot read or mutate admin data.
- Exercise dashboard, catalog lifecycle, inventory delta/audit, order state
  rules, delivered COD collection, payments, coupons, and customers.

## Paymob sandbox

- Confirm Payment Intention fields and hosted checkout against current official
  merchant documentation and the configured EGP sandbox integration.
- Complete success, failure, browser refresh, and retry attempts on one order.
- Send valid, invalid, modified, missing-HMAC, oversized, wrong-content-type,
  duplicate, and late-success callbacks to the webhook.
- Verify only an authenticated callback changes state and duplicates cause no
  side effects. Refunds stay disabled until the merchant contract is proven.

## Release and rollback

- Confirm HTTPS, CSP/HSTS, canonical URL, robots, sitemap, and secret handling.
- Confirm structured logs contain stable references but no secrets or payloads.
- Back up PostgreSQL, deploy the tested artifact, run smoke checks, and monitor
  auth, checkout, webhook, and inventory errors. Migrations remain forward-only;
  database correction requires a new reviewed migration.
