# Nexora release readiness

Quick reference for building and deploying Nexora. See
`docs/release-checklist.md` for the full external QA/verification matrix
and `docs/architecture.md` for the phased delivery history.

## Project

Nexora is a Next.js (App Router) modular monolith: Server Components and
Server Actions call a server-only data layer directly, Auth.js owns
sessions, Prisma owns PostgreSQL access, and Zod schemas define the
untrusted-input boundary. Payments support COD and Paymob (HMAC-verified
webhook). No separate backend service.

## Runtime

- Node.js `22` (see `.nvmrc`; `package.json` engines require `>=20.9.0 <25`).
- PostgreSQL (any version compatible with the committed Prisma migrations;
  verified against PostgreSQL 16).

## Install

```bash
npm ci
```

`npm ci`'s `postinstall` hook runs `prisma generate`, which requires
network access to `binaries.prisma.sh` to fetch the query/schema engine.
In network-restricted environments this step can fail with a `403`; see
"Known limitations" below.

## Environment variables

Copy `.env.example` to `.env` and fill in real values. Required outside
development: `DATABASE_URL`, `AUTH_SECRET`. Payment fields
(`PAYMOB_*`) are only required when `PAYMENT_PROVIDER=PAYMOB`. Full list
and validation rules live in `lib/env.ts`.

## Database setup / migrations

```bash
npx prisma migrate deploy
```

Migrations are forward-only (`prisma/migrations/`). Never use
`prisma migrate dev` or hand-edit an applied migration in production.

## Development

```bash
npm run dev
```

## Build & start

```bash
npm run build
npm run start
```

## Tests

```bash
npm run lint
npm run typecheck
npm test
TEST_DATABASE_URL="postgresql://..." npm test   # also runs PostgreSQL integration tests
```

## Deployment sequence

```text
Install dependencies (npm ci)
  → Configure environment (.env)
  → Apply migrations (prisma migrate deploy)
  → Build (npm run build)
  → Start (npm run start)
```

Migrations are a deliberate, explicit step — Nexora does not run them
automatically at application startup.

## Testing status

- Lint: PASS.
- Unit tests (`npm test`): PASS.
- PostgreSQL integration tests (`TEST_DATABASE_URL=... npm test`) and
  concurrency/resilience scripts (`scripts/phase3-concurrency-check.mjs`,
  `scripts/phase5b-admin-integration-check.mjs`,
  `scripts/phase5c-resilience-check.mjs`): DATABASE-INTEGRATION-VERIFIED
  against a real, migrated PostgreSQL instance.
- Typecheck / production build / production start: NOT TESTABLE in a
  network-restricted sandbox (see "Known limitations"); no code defect
  identified.
- Browser E2E: NOT TESTABLE here; still required before a production
  release — see `docs/release-checklist.md`.

## Scaling

- Rate limiting is in-memory, single-instance (`lib/rate-limit.ts`).
  Correct for a single Node.js instance; a shared store (Redis or a
  Postgres-backed counter) is a documented future decision for
  horizontal scaling, not implemented.
- No caching/queue infrastructure beyond Next.js's own caching is in use.
  Introduce it only when an actual scaling trigger (measured load,
  multi-instance deployment) makes it necessary.

## Known limitations (this sandbox only)

- Prisma engine binaries could not be downloaded (`binaries.prisma.sh` →
  `403 Forbidden`), so the generated Prisma client (`lib/generated/prisma`)
  could not be produced here. This blocks `prisma generate`,
  `prisma migrate deploy`, `npm run typecheck`, `npm run build`, and
  `npm run start` in this environment specifically. Database-level
  verification (raw SQL migrations, constraints, and concurrency scripts
  in `scripts/`) is unaffected and passes.
- Browser binaries are also unavailable, so browser-based E2E cannot run
  here; see `docs/release-checklist.md` for what a real environment must
  still verify.

Outside this sandbox, with normal network access, none of the above
apply.
