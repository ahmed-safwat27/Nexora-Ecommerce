# Phase 9 QA evidence harness

These scripts produced the evidence cited in `docs/phase9-*.md`. They are **verification tooling, not application code**: nothing
in `app/`, `lib/` or `components/` imports them, and they add no dependency to `package.json`.

* They target **disposable** PostgreSQL databases and synthetic accounts only. Never point them at real data.
* Browser scripts use Playwright's Chromium, resolved from a global install (`/opt/npm-global/lib/node_modules/playwright` and
  `/opt/pw-browsers/...` in the authoring environment). Adjust those two paths for your machine. `responsive-a11y.mjs` also
  needs `axe-core` (`npm i axe-core@4` in a scratch directory, path at the top of the script).
* No credentials are stored here. Set them in your shell: `QA_DB_URL_BASE` (e.g. `postgresql://user:pass@localhost:5432`),
  `QA_AUTH_SECRET` (any random string), `SEED_PASSWORD` (the seed script's password), `PGPASSWORD` for `db-rehearsal.sh`.
* HTTPS rig: `openssl req -x509 -newkey rsa:2048 -nodes -keyout tls/key.pem -out tls/cert.pem -days 2 -subj /CN=localhost
  -addext subjectAltName=DNS:localhost` inside this directory, then `serve.sh` (production server on :3100 + TLS proxy on :3443).
  Production-mode cookies are `Secure`, so the app must be reached over HTTPS to sign in.
* `PRISMA_SCHEMA_ENGINE_BINARY` defaults to a stub only because the official schema engine could not be downloaded there. With a
  reachable engine, unset it and use the real `prisma migrate deploy` / `migrate diff` instead (see docs/phase9-database-verification.md).

| Script | Evidence |
|---|---|
| `db-rehearsal.sh` | fresh/upgrade migration rehearsals, Phase 8 rollback + guard, backup/restore (15 checks, self-asserting) |
| `csp-repro.mjs`, `sweep.mjs` | CSP violations and console errors, anonymous / customer / admin |
| `authprobe.mjs`, `rsc-control.mjs` | admin pages and RSC payloads as anonymous / customer / demoted admin, with a positive control |
| `notfound.mjs`, `orderdiff.mjs`, `oracle.mjs`, `status-as-customer.mjs` | real HTTP statuses; foreign vs random ID indistinguishability |
| `request-security-probe.mjs` | cookie flags, upload/locale/webhook handlers, open-redirect handling |
| `responsive-a11y.mjs`, `axe-negative-control.mjs` | overflow at 8 widths + axe WCAG A/AA, en + ar, with a negative control |
| `perf-support.ts` | timings of the real Support query functions |
| `env-validation-probe.cjs` | production environment validation matrix |
| `seed-fixtures.ts` | two customers + admin + marker data, via the real Server Actions |
