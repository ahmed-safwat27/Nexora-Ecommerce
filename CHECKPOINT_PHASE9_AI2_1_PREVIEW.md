# Checkpoint: Phase 9 + AI-2.1 Competition Preview

Branch `integration/phase9-ai2.1-competition-preview`. Two-parent merge commit `f5b6474414046bc09575e7f087e744e1406de113`
(parents: Track A Phase 9 `b2d2222048ad4caa16d4dd5b0d6d25f730929000`, Track B AI-2.1 `a49ef6462d2a57637bb9b10aa503b2eebef32958`),
explicit content-level merge base = Track B root `e2baad3` (Phase 4F tree). Last code/test commit: `3d45d9ae49951b316a991ef79c1981761b6cebc5`.

* Full detail, evidence and statuses: `PHASE9_AI2.1_COMPETITION_INTEGRATION_REPORT.md`.
* How to run it: `LOCAL_PREVIEW_GUIDE.md`. Browser QA tooling: `scripts/preview-qa/README.md`. Screenshots: `docs/preview-qa-screenshots/`.

## What this checkpoint is

Everything in Phase 9 (storefront, commerce with COD, admin, notifications, Customer Support, hardening) plus everything implemented in AI-1 to AI-2.1
(Fake-Provider assistants for anonymous, customer and administrator, conversations, usage, quota, rate-limit abstraction, flags), on one schema
(26 migrations, nothing renamed or edited), plus inert **Coming Soon** pages for Nexora Intelligence features that do not exist.
It adds no AI-2.2 work, no provider, no billing, no payment feature.

## Results (details in the report)

PASS: `tsc`, ESLint (0 errors), `prisma validate`, production build, 1,944/1,944 tests with PostgreSQL, 43/43 HTTP suites against the production server,
Chromium QA (68 page loads x 3 widths, EN/AR, 3 roles; 0 axe violations), AI authorization matrix, RSC payload isolation, production fail-closed.
BLOCKED: official Prisma `migrate status/deploy/diff` (engine unreachable in the authoring sandbox; SQL replay of 26 migrations and a Phase 9 -> merged upgrade both succeeded but do not change that status).
NOT_TESTED: Paymob, Google Maps, physical devices, screen readers, Firefox/Safari, load.
COMING_SOON: saved product cards, personalization, advanced model, human hand-off, admin insights/inventory/automation/analytics, plans and billing.
OWNER_INPUT_REQUIRED: AI2-D1..D7, Phase 9 owner decisions 1-22. DEFERRED: AI-2.2, real providers.

## Rules this checkpoint keeps (for the next integrator)

* Migrations are frozen: Phase 9's 23 by `migration-immutability-phase9`, Track B's 3 by `tests/fixtures/track-b-ai-migrations.sha256.json`. New migrations must sort after `20261217091000_support_customer_conversations`.
* Public AI allow-list is exactly `/assistant`, `/api/ai/public/chat`, `/api/ai/public/session` (exact match). Anonymous AI is **not** safe for an unrestricted audience: the limiter is per process and shared with Track A's limiters (fail-open above 50,000 keys).
* All app Zod imports go through `@/lib/zod`. Do not add a `loading.tsx` above a page that calls `notFound()`/`redirect()`.
* The Fake Provider is refused when `NODE_ENV=production`; the live AI chat is demonstrable only on the development server.
* Not production-ready. Do not describe it as such.
