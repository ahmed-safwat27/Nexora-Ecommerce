# Nexora Track B / AI-2.1: Customer Intelligence Readiness and Hardening

Branch `track-b/ai-2.1-customer-readiness`, created from the AI-2 head commit `b4a46f1` ("AI-2: checkpoint wording"). Full Git history preserved (the 37 AI-2 commits plus the AI-2.1 commits). AI-3 was not started. No Track A file was changed or copied. No provider, schema, migration or dependency was added.

## 1. Baseline
* Archive `Nexora_TRACKB_AI2_checkpoint.zip`, SHA-256 `ae676f1462a0d0ca969ce8e2df0b2bb34356e2b7dd366957130903c8544a9949` (the value in the task brief, `ae676f1462a0d0ca969ce8e2df0b2bb34356e2b7dd366957130903c8544a9949`, identical). The upload was not modified.
* The AI-2 archive was created from AI-1.1 baseline `410982d`; it is present in history, as are `e2baad3` (Phase 4F baseline) and the 37 AI-2 commits.
* Baseline re-run before any change (PostgreSQL 16, disposable databases): unit **921/921**, integration **428/428** (158 + 186 + 84; 20 files, 0 skipped, no hook failures), `tsc` clean, ESLint 0 errors and 1 warning (unused `GUARD` in `scripts/ai2-mutation-check.mjs`), `next build` clean, `prisma validate` clean. The unit suite needs `DATABASE_URL` and `SEED_PASSWORD` set (otherwise `seed-admin.test.ts` fails to load); the AI-2 report did not say so. The AI-2 report said 21 integration files; there are 20 (the totals match).

## 2. Prisma generated client: discrepancy resolved
* The AI-2 report's statement that the generated client was byte-identical to AI-1.1's is **wrong**. Correction: the shipped AI-2 client is identical to a fresh generation from the AI-2 schema (same file list and tree digest) and contains `AiAnonSession`, `AiAnonMessage` and `AiQuotaReservation.anonymous`. It differs from a fresh generation from the AI-1.1 schema (`410982d`) in 9 entries (7 changed, 2 added). I compared against a regeneration from the AI-1.1 schema, not against the AI-1.1 archive itself, which I did not have. The AI-2 client was never replaced.
* A genuine schema engine was built from `prisma/prisma-engines` commit `e922089b...` (the commit Prisma 7.9.1 pins) with Rust 1.97 (the repository pins 1.92), as a debug build. No placeholder binary was used.
* `prisma generate` does not invoke the schema engine (a wrapper recorded zero calls); Prisma 7 builds the client with its bundled WASM and only needs the binary path to exist. So generation was real in AI-2 too, but a placeholder was never proof of an engine run. The genuine engine was exercised by `migrate deploy` (all 19 migrations applied), `migrate status` and `migrate diff`.
* **Pre-existing drift (Track A, not caused by Track B):** `migrate diff` of the migrated database against `schema.prisma` shows Commerce differences: `Cart_sessionCartId_idx` and `Cart_userId_idx` exist in migrations but not in the schema, `AdminAuditEvent.metadata` type, and `updatedAt` defaults on Category, Coupon, Payment, Product and ProductVariant. The diff is identical with the 16 pre-AI migrations and the pre-AI schema, and contains nothing about AI tables. A future `prisma migrate dev` would generate a migration for it.

## 3. Files changed
Application: `components/intelligence/customer-assistant.tsx`, `lib/intelligence/{ui-strings,anonymous,http,http-anonymous,retention,runtime,config.server}.ts`, `scripts/ai-purge-expired.ts`.
Tests: `tests/ai-customer-readiness.test.ts` (new), `tests/integration/customer-anonymous-db.test.ts` (+10).
Tooling (optional, not dependencies): `scripts/qa/customer-ai-browser-qa.py`, `scripts/qa/customer-ai-fixtures.sql`, `scripts/qa/catalog-performance.ts`.
Docs: `CHECKPOINT_AI2_1.md`, `docs/customer-intelligence.md` (section 13), `docs/customer-ai-evaluation.md`, `docs/release-readiness.md`. `CHECKPOINT_AI2.md` is unchanged (its Prisma statement is corrected here).

## 4. Verification
| Check | Result |
|---|---|
| Unit tests | **929/929** (921 + 8). Command: `env -u TEST_DATABASE_URL DATABASE_URL=<placeholder> SEED_PASSWORD=<throwaway> npx tsx --test tests/*.test.ts` |
| PostgreSQL integration | **438/438** (428 + 10), 0 skipped, 0 `not ok`, 0 hook failures. Three shards over `ls tests/integration/*.test.ts \| LC_ALL=C sort` (20 files): files 1-7 = 158, 8-14 = 196, 15-20 = 84 (`npx tsx --test <files>`, `TEST_DATABASE_URL` set, migrations applied with `prisma migrate deploy`) |
| Customer AI backend evaluation | 95/95, unchanged (inside the integration suite) |
| Anonymous quota concurrency, session isolation, tool authorisation, prompt injection | included above; all pass |
| TypeScript | clean |
| ESLint | 0 errors, 1 pre-existing warning |
| `prisma validate`, genuine-engine `migrate deploy` / `status` | pass |
| Prisma schema parity | the schema-parity integration test passes; schema and migrations unchanged |
| `next build` | clean (placeholder environment) |
| Migration replay | all 19 migrations on empty PostgreSQL 16 with the genuine engine, no errors |
| Browser QA (Chromium 159, `next dev`, Fake Provider) | **104/104** (A+B 27, C 14, D 16, E 10, F 30, G 7), run from a fresh server on the final code |
| Archive integrity after fresh extraction | see section 17 |

Not run: `tests/http/catalog-redirects-http.test.ts` (needs a running server; unchanged by this phase).

## 5. Browser QA (signed-in `/account/assistant`)
Verified in Chromium: English and Arabic flows, product cards and links, comparison, budget, price formatting (including 780.50 and 12,345.05, Arabic digits and `ج.م`), verified and unavailable store policy (the data reaches the reply; the customer-facing wording is the model's and is not validated), hidden/draft/archived-category products never shown, RTL layout, error and loading states, history restore, new chat, deletion, draft preserved after a failed request, no duplicate submissions, product context (product, category, clearing, switching, invalid slug, hidden product, invalid category, tampered query and body), keyboard flow and focus, live regions, alerts, accessible names, and 320/360/768/1440 px in English and Arabic with long names and long messages. The defects found and fixed are listed (docs section 13.1). The checks are scripted in `scripts/qa/customer-ai-browser-qa.py`.
**Not browser-verified:** the anonymous screen (blocked by Track A), Firefox, Safari, real phones, screen readers, a production build. Colour contrast was not measured.
**Track A finding:** below 480 px every `/account` page scrolls sideways (104 px at 360 px) because of the shared account sidebar. The responsive checks hide that sidebar in the browser to measure the assistant itself.

## 6. Signed-in flow
See section 5 and docs 13.1.
## 7. Anonymous handler and security
Identity model unchanged (256-bit token, SHA-256 hash stored, HttpOnly, SameSite=Strict, narrow path, `Secure` on HTTPS, fixed 24 hours, separate tables, no history merge, 409 for signed-in visitors, public tools only). Of the 20 requested scenarios, 12 were already covered by AI-2 tests; added: malformed and invented tokens, wrong origin, oversized body, exact 24-hour expiry, spoofed headers, cap exhaustion, retention failure. Findings: session-cap exhaustion (fixed) and the proxy origin problem (fixed). Details: docs 13.2 and 13.3.
## 8. Public proxy blocker
Unchanged and still open (AI2-T1). Verified in a browser session: signed-out `/assistant`, `/api/ai/public/session` and `/account/assistant` return 307 to `/auth/signin`; a signed-out anonymous POST is redirected, sets no cookie and creates no session row; signed-in visitors get 409 on the public endpoints. The tripwire test is untouched. **Anonymous end-to-end is not complete.**
## 9. Quota and session-creation abuse
Database quota holds against spoofed addresses, rotating cookies and concurrency. Session cap exhaustion was reproduced and fixed. One abuser can still consume the shared anonymous ceiling (availability risk). The in-memory limiter is not a shared boundary. Requirement: edge limiter before rollout (docs 13.3).
## 10. Retention
Expired anonymous sessions and conversations are unreadable at once, also when the purge fails. The purge dry run now reports all four row kinds. **No schedule exists: production blocker.** Runbook: docs 13.6.
## 11. Search performance
Measured at 100, 500 and 1,000 products (docs 13.4). Acceptable to about 500; reconsider around 500-1,000; cache of the load alone not justified; no database search service or embeddings.
## 12. Product reference persistence
Not persisted; documented and pinned by a test (docs 13.5).
## 13. Arabic and English backend evaluation
95 cases unchanged (36 Arabic, 58 English, 1 mixed), all passing. Fake Provider only: no model-quality claim, no Egyptian Arabic quality claim.
## 14. Provider status
Fake Provider only; none selected; Ollama and any live provider deferred to AI-8. The Fake Provider is refused in production (unit-tested). Admin AI isolation untouched.
## 15. Feature-flag verification
Unit-tested without any database, provider or quota access: all flags off; master and Admin on with Customer off; Customer on with anonymous off; invalid provider; Fake Provider refused in production and accepted otherwise; master on with no surface is an invalid configuration (fails closed). Browser: Customer on and anonymous on, with the public route blocked by the proxy. Disabled routes return 404 and create no session, usage or reservation.

## 16. Remaining owner decisions
AI2-D1 (aliases, list still empty), D2 (attributes), D3 (returns), D4 (delivery), D5 (support hours), D6 (order details), D7 (anonymous rollout and budget). Nothing was invented; anonymous stays off by default; unavailable policies stay unavailable.

## 17. Status summary
**Implemented and verified:** signed-in Customer AI UI (Chromium, dev server), anonymous handler behaviour, quota and session protections, retention readability, origin check, flag matrix, performance measurements.
**Implemented but browser-unverified:** anonymous screen.
**Blocked by Track A:** anonymous public routes (AI2-T1); account sidebar overflow; schema drift; AI2-T2, T3, T4 at integration.
**Blocked by environment:** a production-mode browser run (production refuses the Fake Provider); Vercel or other host behaviour; the genuine engine is a debug build from source (not the official binary).
**Owner decision required:** D1 to D7.
**Deferred to AI-8 or Track C:** live provider and model quality, Ollama, persisted references, shared visibility rule.
**Production blockers:** scheduled purge; edge rate limiter and trusted client address (anonymous); Track A public routes (anonymous); canonical `NEXT_PUBLIC_APP_URL`; a real provider and its testing; Arabic string review; owner decisions.
