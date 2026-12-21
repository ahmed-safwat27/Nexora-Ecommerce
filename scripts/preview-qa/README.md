# Competition-preview browser QA harness

Verification tooling for the Phase 9 + AI-2.1 Competition Preview. Not application code (nothing in `app/`, `lib/` or `components/`
imports it) and it adds no dependency to `package.json`. Use disposable databases and synthetic accounts only.

Prerequisites (outside the repo): `npm i -g playwright` (or a local scratch install) with a Chromium browser, and `npm i axe-core@4` in the
directory you run from (or `NODE_PATH`). Set `SEED_PASSWORD` to the password used by `npm run db:seed` (12+ characters).

| Script | What it does |
|---|---|
| `sweep.cjs` | `ROLE=anon\|customer\|admin node scripts/preview-qa/sweep.cjs`. Visits the role's pages in English and Arabic at 375 / 768 / 1280 px and records HTTP status, `dir`/`lang`, console errors, CSP violations, failed requests, broken images, horizontal overflow and axe WCAG 2.0/2.1 A + AA violations. Screenshots and `result_<role>.json` go to `QA_OUT` (default: system temp dir). |
| `ai-demo.cjs` | Needs the **AI demo mode** server (`next dev` with the AI flags and `NEXORA_AI_PROVIDER=fake`, see `LOCAL_PREVIEW_GUIDE.md`). Drives the anonymous, customer and administrator chat UIs in both languages and probes the signed-out / cross-role / foreign-Origin matrix. |
| `tls-proxy.mjs` | Optional HTTPS front for `next start` (Production CSP contains `upgrade-insecure-requests`, so redirects on plain `http://` get upgraded). Create a throw-away certificate first: `openssl req -x509 -newkey rsa:2048 -nodes -keyout tls/key.pem -out tls/cert.pem -days 2 -subj /CN=localhost -addext subjectAltName=DNS:localhost` inside this directory (`tls/` is git-ignored). Listens on 3443, forwards to 3100 (`UP`, `TLS_PORT` override). |

Run the sweep against the TLS proxy with `BASE=https://localhost:3443`. Do not set `AUTH_URL` for that run: the redirects must follow the request origin.
What these scripts do **not** cover: real Paymob, Google Maps, physical devices, screen readers, Safari/Firefox.
