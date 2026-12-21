# Local verification procedure (uses YOUR environment; never share secrets)

Use an **isolated, disposable** database. Never point these steps at production or personal data.
You never need to paste or upload `.env` values anywhere.

## 1. Isolated databases
Create two empty local Postgres databases, e.g. `nexora_verify` and `nexora_test`, owned by a throwaway role.
Set variables **in your shell only** (do not commit them):

    DATABASE_URL=postgresql://<role>:<password>@127.0.0.1:5432/nexora_verify
    TEST_DATABASE_URL=postgresql://<role>:<password>@127.0.0.1:5432/nexora_test
    SEED_PASSWORD=<any 12+ character throwaway value>
    AUTH_SECRET=<random 32+ characters>
    NEXT_PUBLIC_APP_URL=https://example.com      # production mode requires an https URL
    AUTH_TRUST_HOST=true                         # needed only to run `next start` on localhost

Apply the schema to BOTH databases: `DATABASE_URL=<each url> npx prisma migrate deploy`.

## 2. Automated checks
    npm ci
    npm run typecheck
    npm run lint
    npm test            # with the variables above set: expect 256 tests, 0 skipped, 0 failed
    npm run build

Without `DATABASE_URL`/`TEST_DATABASE_URL`/`SEED_PASSWORD` the suite reports 186 tests (5 skipped, and `seed-admin` fails
because importing `db/seed.ts` requires `DATABASE_URL` and `SEED_PASSWORD`). That is environment, not a regression.

## 3. Seed and run
    npm run seed        # project dev seed (admin@example.com / john@example.com, password = SEED_PASSWORD)
    npm start

## 4. Smoke checks (curl) - already passed in the review sandbox, repeat locally
* `POST /api/locale {"locale":"ar"}` (signed out) -> 200 + `locale` cookie; GET -> 405; invalid locale -> 400.
* Pages with cookie `locale=ar` -> `<html lang="ar" dir="rtl">`, Arabic titles; `locale=en` -> `lang="en" dir="ltr"`.
* Signed out `/admin` -> 307 to `/auth/signin`.
* Signed in as `john@example.com` (customer): every `/admin/**` response must contain no admin data (no `admin@example.com`).

## 5. Manual browser checklist (NOT done in the review sandbox - no browser available)
Test in Arabic and English, desktop and ~390px mobile width.
Customer: home, search (+header suggestions), categories, product (gallery arrow keys), cart (quantity, coupon, free-shipping hint), checkout (+ map picker), sign-in/up, account (orders, profile, support), order page.
Admin: dashboard (range filter), sidebar, products (list/new/edit/variants/upload), categories, coupons, inventory adjustment, customers, orders (status update), payments, support, notifications bell; dropdowns, dialogs, toasts.
Look for: mirrored layout, drawer opening from the start side, no horizontal overflow, tables aligned to start, directional arrows, Arabic digits/currency, focus rings, language switch keeping state.

## HTTP redirect regression tests (Phase 3E)

`tests/http/catalog-redirects-http.test.ts` asserts real status codes and `Location` headers of a running production
build. It is skipped unless `HTTP_TEST_BASE_URL` is set:

```bash
npm run build && npm run start -- -p 3100   # in one terminal, against a seeded database
HTTP_TEST_BASE_URL=http://127.0.0.1:3100 npm test   # in another
```

Optional `HTTP_TEST_CATEGORY` (default `clothing`) must be an active seeded category with at most 12 products.

## Google Maps checks (Phase 4A)

Not run in the review sandbox (no browser, no key). See `docs/google-maps-setup.md` section 4 for the browser procedure: map renders, no CSP violations, and the three failure drills leave manual checkout working.
