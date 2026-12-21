# Nexora Competition Preview: local execution guide

Branch `integration/phase9-ai2.1-competition-preview` = Track A Phase 9 + Track B AI-2.1, integrated for a judging demo that runs **on one
computer** (or in a controlled presentation environment). It is not a production deployment and must not be exposed to an unrestricted
public audience (see "Safety rules" below).

## What you need

* Node.js 20.9+ (tested on 22), npm, PostgreSQL 14+ (tested on 16.15), a Chromium-based browser.
* A **disposable** database. Never point the preview at real data. Never run migrations against a production database.

## Mode A: presentation mode (production build, recommended for judging)

This is the full store: storefront, cart/checkout (cash on delivery), customer account, support, admin dashboard, notifications, English and
Arabic (RTL). Nexora Intelligence appears as **Coming Soon** pages for what is not built; the AI chat pages return 404 because the AI flags are
off by default (the Fake Provider is refused in a production build, by design).

```bash
cp .env.example .env
# edit .env:
#   DATABASE_URL=postgresql://USER:PASSWORD@localhost:5432/nexora_preview
#   AUTH_SECRET=<any random 32+ character string>          # or: npx auth secret
#   AUTH_TRUST_HOST=true                                    # required to run `next start` on localhost
#   NEXT_PUBLIC_APP_URL=https://nexora.example.test         # production validation wants a public HTTPS URL; used for metadata/sitemap only
#   SEED_PASSWORD=<12+ characters>                          # password of the demo accounts
#   delete the trailing NODE_ENV=development line           # `next build` sets NODE_ENV itself
createdb nexora_preview                                     # or CREATE DATABASE in psql

npm ci                                                      # also runs `prisma generate`
npx prisma migrate deploy                                   # applies all 26 migrations (see note 1)
npm run seed                                                # 3 products, 4 categories, admin + customer demo accounts
npm run build
npm run start                                               # http://localhost:3000
```

Demo accounts (password = your `SEED_PASSWORD`): administrator `admin@example.com`, customer `john@example.com`.

Suggested tour: home, shop, product page, cart, checkout (COD) as `john@example.com`; account pages (orders, addresses, notifications, **support**,
**Nexora Intelligence**); switch language with the globe icon (Arabic = RTL) and theme with the moon icon; then sign in as the administrator:
dashboard, products, orders, inventory, payments and reconciliation, coupons, customers, **support inbox**, notifications, **Nexora Intelligence**.

Notes for this mode:

1. **Migrations.** `prisma migrate deploy` needs Prisma's schema engine (downloaded from `binaries.prisma.sh` on first use). It could not be
   downloaded in the authoring sandbox, so the official command is **BLOCKED / NOT_TESTED there**; the same 26 migration files were replayed
   with `psql` in sorted-name order instead (fresh database and upgrade of an existing Phase 9 database, schema identical). On a normal
   machine, use the official command above.
2. **http versus https.** On plain `http://localhost` everything works, including sign-in (Chrome accepts `Secure` cookies on localhost; Firefox and
   Safari were not tested). Because the production Content-Security-Policy contains `upgrade-insecure-requests`, a signed-out visitor sees two
   or three harmless `ERR_SSL_PROTOCOL_ERROR` lines in the browser console on the category and cart pages (link prefetches that Chrome upgrades to
   https). For a console-clean demo put a TLS front in front of the server: `scripts/preview-qa/README.md` ("tls-proxy.mjs"). Do not weaken the CSP.
3. Do **not** set `AUTH_URL` for the https rig; redirects must follow the request origin.
4. Payments are cash on delivery only. Paymob was never run (no sandbox credentials); Google Maps address picking only works in its fallback
   (manual address) mode unless you add your own key.

## Mode B: AI demo mode (development server, Fake Provider)

Shows the **implemented** Nexora Intelligence surfaces: the anonymous shopping assistant (`/assistant`), the signed-in customer assistant
(`/account/assistant`) and the administrator assistant (`/admin/assistant`), with conversations, persistence, usage records, quotas and rate limits.
Replies come from the deterministic **Fake Provider**, which is clearly labelled in the UI: it is **not** a language model. No real provider has
been approved or integrated.

```bash
# same .env as Mode A, plus (shell or .env):
NEXORA_AI_ENABLED=true
NEXORA_AI_CUSTOMER_ENABLED=true
NEXORA_AI_ADMIN_ENABLED=true
NEXORA_AI_ANONYMOUS_ENABLED=true        # optional: the signed-out /assistant page
NEXORA_AI_PROVIDER=fake
npm run dev                             # http://localhost:3000 (development server; NODE_ENV=development)
```

A production build with these flags fails closed (the Fake Provider is refused when `NODE_ENV=production`; the AI routes answer 404 and the server
logs `ai.config.invalid`). That is intentional and verified; do not work around it. Dev mode is slower on first load and prints framework warnings;
use Mode A for everything except the live AI chat.

## Safety rules for presenting

* Keep the AI flags off unless you are demoing locally or in a controlled room. **Do not expose the anonymous assistant to an unrestricted public
  audience.** The per-client rate limiter is per process, keys on forwarded headers and is **not** a multi-instance or edge-grade abuse boundary;
  that has not been fixed in this preview.
* No secrets are committed. `.env` is git-ignored. Use throw-away passwords and a throw-away database.
* The public AI allow-list is exactly `/assistant`, `/api/ai/public/chat`, `/api/ai/public/session`. Do not add to it.
* `NEXORA_AI_*` retention has **no scheduler** (an owner decision); expired anonymous data is unreadable but not purged automatically.

## Running the checks yourself

```bash
npm run typecheck && npm run lint
TEST_DATABASE_URL=postgresql://USER:PASSWORD@localhost:5432/nexora_test DATABASE_URL=$TEST_DATABASE_URL SEED_PASSWORD=... NODE_ENV=test AUTH_SECRET=... npm test
```

The integration tests expect a database that already has all migrations applied. Browser QA: `scripts/preview-qa/README.md`.

## Resetting

Drop and recreate the preview database, then repeat `migrate deploy` and `npm run seed`. Seeding is idempotent for the demo accounts and products.
