# CHECKPOINT AI-2: Customer Intelligence (Track B)

Branch `track-b/ai-2-customer-intelligence`, created from `track-b/ai-1.1-quota-hardening` (HEAD `410982d`). Track A was not merged or modified. **Not production-ready** (see Blockers).
The SHA-256 of the delivered ZIP is reported in the hand-off message (a file cannot contain the hash of the archive that contains it).

## 1. AI-1.1 baseline verification (done before any AI-2 work)

Archive `Nexora_TRACKB_AI1_1_checkpoint.zip` (sha256 `78d6daca54d4623682b7e0c5fafdf7b0b43dbe8e49514ed30c2c55915fe42b5b`): integrity clean; git history intact (10 commits, `git fsck` clean, correct branch, clean tree);
all 18 migrations apply in order to an empty PostgreSQL 16 (24 tables); `AiQuotaReservation` matches its migration; `quota.ts` matches the report (advisory lock, `lock_timeout` 4 s below the 8 s transaction timeout, per-user and
platform counts, fail-closed); baseline suites 870 unit + 286 integration green; `tsc` and ESLint clean; own mutation (advisory lock removed) failed 6 of 16 quota DB tests. Hard-stop criteria passed.

## 2. Final acceptance

| Area | Result |
|---|---|
| Public catalog intelligence | Verified on PostgreSQL (visibility, integer cents, no ids/cost/stock counts) |
| Search and ranking | Verified deterministic and bounded; **Arabic<->English bridging unavailable until AI2-D1** |
| Product comparison | Verified; structured fields only, unavailable attributes listed |
| Similar products | Verified; stored facts only, deterministic |
| Budget discovery | Verified; Commerce shipping rule reused; integer cents; truncation disclosed |
| Store policy source | Verified facts only; returns, delivery time, coverage explicitly unavailable |
| Own-order access | Owner-scoped in the query; minimization and states verified on PostgreSQL |
| Anonymous access | Public tools only (handler level). **Not reachable by signed-out visitors until Track A dependency AI2-T1** |
| Conversation isolation | Verified (separate tables, no merge on login, signed-in refused on the anonymous endpoint) |
| Quota enforcement | AI-1.1 protections unchanged and re-tested; anonymous per-session, aggregate and platform limits verified incl. concurrency |
| Arabic and English | Automated **backend** evaluation, 95 cases; no live-model validation |
| UI and RTL | Implemented and compiled; **not browser-tested, no component render tests** (deferred) |
| Commerce regression | Full unit and integration suites green; no Commerce production file modified |
| Security | All required tests pass; 30 of 31 mutations killed, 1 redundant by design |

## 3. Verification (final tree, exact results)

| Gate | Command | Result |
|---|---|---|
| Unit | `npx tsx --test tests/*.test.ts` | 921 tests, 921 pass, 0 fail, 0 skipped, 0 cancelled |
| Integration (PostgreSQL 16) | `npx tsx --test <shard files>` in 3 file-sorted shards (8 + 6 + 7 files; coverage of all 21 files verified) | 158 + 160 + 110 = 428 pass, 0 fail, 0 skipped |
| Baseline for comparison | AI-1.1 | 870 unit + 286 integration; AI-2 adds 51 unit + 142 integration |
| TypeScript | `npx tsc --noEmit` | exit 0 |
| ESLint | `npx eslint .` | exit 0 |
| Prisma | `prisma validate`, `prisma generate` | pass (generate run with `PRISMA_SCHEMA_ENGINE_BINARY=/bin/true`, see below) |
| Production build | `npx next build` (placeholder env, see below) | exit 0; new routes compiled |
| Migration replay | all 19 migrations applied with `psql` to a fresh database | 26 tables; `ai-schema-parity` 7/7 against it |
| Quota concurrency | `customer-anonymous-db.test.ts` | 3 consecutive runs 25/25 before the 26th test (platform ceiling) was added; 26/26 in the final integration shard run |
| Mutation checks | `node scripts/ai2-mutation-check.mjs` (in chunks) | 30 killed, 1 redundant by design, 0 survivors at the end |

**Not run / limits:** `prisma migrate diff` and `prisma migrate deploy` were **not run** (the sandbox cannot download Prisma's schema engine); parity was verified with the repo's own schema-parity test and a psql replay instead. `prisma generate`
used a stand-in engine path, and its output is byte-identical to the client shipped in the AI-1.1 archive. The build used placeholder environment values. **No browser testing was done.** One production-build HTTP smoke check was made with
curl (default flags: all new routes redirect signed-out requests to sign-in; no `Set-Cookie`); signed-in and flag-on flows were not exercised over HTTP. The sandbox terminates background processes between calls, so PostgreSQL was restarted inside each call.

## 4. Changes

New migration `20261213090000_ai_anonymous_sessions` (additive; rollback in its header): tables `AiAnonSession`, `AiAnonMessage`; column `AiQuotaReservation.anonymous`; one index. No existing migration edited. No new dependencies (`package.json` and the lockfile are unchanged).
57 files changed (33 added, 24 modified; +4,606/-69). Production code (added): `lib/intelligence/anonymous.ts`, `http-anonymous.ts`, `ui-context.ts`; `customer/{address-intent,budget,catalog-service,catalog-types,policy,references,similar}.ts`, `customer/search/{aliases,normalize,rank}.ts`;
`services/{catalog-db,orders,page-context}.ts`; `app/api/ai/public/{chat,session}/route.ts`; `app/(root)/assistant/page.tsx`; `components/intelligence/customer-assistant.tsx`; the migration; `scripts/ai2-mutation-check.mjs`.
Production code (modified): `config`, `context`, `customer/tools`, `http`, `orchestrator`, `prompts`, `quota` (existing function untouched, new functions appended), `rate-limiter`, `retention`, `runtime`, `tools/{define,pipeline,types}`, `types`, `ui-strings`, `usage`, `prisma/schema.prisma`, `.env.example`,
`app/(root)/account/assistant/page.tsx`. Tests: 3 PostgreSQL suites, 4 unit files, fixtures/helpers; existing tests updated only where a count, list or setup had to reflect AI-2 (schema parity, guards, quota backfill setup, one Phase 4E allow-list line, shared helper).
Docs: `docs/customer-intelligence.md`, `docs/customer-ai-evaluation.md`, `CHECKPOINT_AI2.md`, and dated amendments to the five named documents (originals preserved).

## 5. Defects found while building (all fixed and covered by tests)

Silent budget truncation; Arabic attached prepositions treated as search terms; digit fragments carrying a search; a shared "unknown client" rate-limit bucket that would have let a few requests lock out every anonymous visitor behind a proxy that does not forward addresses;
the order service accepting an `undefined` owner (Prisma would drop the filter); the mutation script reporting "killed" when no tests ran (database down). Tests that proved too weak were strengthened (platform ceiling on anonymous reservations, fuzzy first-letter rule, reference extraction, layered audience checks).

## 6. Remaining blockers and owner decisions

Production blockers: **AI2-T1** (Track A proxy allow-list: anonymous end-to-end impossible until added); no real provider selected; live-provider quality/latency/cost unvalidated; browser/RTL/keyboard testing not done; the Track A, B and C release gates are not run.
Owner decisions: AI2-D1 alias source; AI2-D2 structured attributes; AI2-D3 return/refund; AI2-D4 delivery time and coverage; AI2-D5 support hours as a commitment; AI2-D6 extra order fields; AI2-D7 whether anonymous visitors are wanted and the budget. Details: `docs/customer-intelligence.md`.
Track A compatibility: AI2-T1..T4 in the same document.

## 7. Archive
`Nexora_TRACKB_AI2_checkpoint.zip`: full tree with Git history; excludes `node_modules`, `.next`, `.env*` (except `.env.example`), logs and build info. It includes the generated Prisma client in `lib/generated/prisma` (git-ignored; the AI-1.1 archive shipped it too).
