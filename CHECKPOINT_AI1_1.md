# Checkpoint AI-1.1: Atomic Quota Enforcement Hardening (Track B)

**Status: the AI-1 daily-quota defects are reproduced, fixed and verified in a sandbox. AI-1.1 is still a development checkpoint, not production-ready**
(real provider, shared per-minute limiter, retention scheduler, Track A/C gates and others remain open; section 11). AI-2 has not been started. No provider,
Fake Provider behavior, permission model or UI component was changed.

- Starting baseline: `Nexora_TRACKB_AI1_checkpoint.zip`, SHA-256 `d2ed7fd00ee3f1597016c8af444a7b2ea5ecd19e6d863550e7e68b15633f332d` (verified before use, preserved unchanged).
  The Phase 4F archive (`5edd113c…e435fe2`) and Track A's working copy were not touched.
- Git: extracted into a new, separate working directory; branch `track-b/ai-1.1-quota-hardening` cut from the AI-1 branch tip (`0322974`). Nothing merged into Track A.

## 1. The reproduced concurrency problem

Verified against the AI-1 code first (`orchestrator.ts` called `countModelCalls` once per turn, then the provider, then `recordUsage` wrote the row afterwards;
`recordUsage` swallows write failures), then reproduced with a throwaway test on PostgreSQL (three independent instances = three connection pools, slow provider to widen the race):

| Repro | Slots allowed | Provider calls made (AI-1) | Provider calls made (AI-1.1, same scenario) |
| --- | --- | --- | --- |
| A. one user, quota 3, 12 concurrent requests over 3 instances | 3 | **12** (all HTTP 200) | **3** (3 x 200, 9 x 429) |
| B. platform ceiling with 4 free slots, 12 users concurrently | 4 | **12** | **4** (8 x 429) |
| C. usage inserts failing, quota 2, 6 sequential requests | 2 | **6** (all HTTP 200) | **2** (200,200,429,429,429,429) |
| D. one turn that keeps requesting tools, quota 1, max rounds 4 | 1 | **5** | **1** (429) |

Three distinct defects: (1) check-then-act race; (2) quota derived from a best-effort audit write; (3) **a third defect not named in the brief**: the check ran once per turn although one turn can make
`1 + NEXORA_AI_MAX_TOOL_ROUNDS` provider calls, so a single request could exceed the quota by itself. The throwaway reproduction was not committed; the same scenarios are permanent tests (section 6).

## 2. The chosen atomic quota design

A **reservation ledger** (`AiQuotaReservation`, one row per provider-call attempt) plus a **transaction-scoped PostgreSQL advisory lock**, implemented only in `lib/intelligence/quota.ts`:

1. Open a transaction; `SET LOCAL lock_timeout = '4s'`; `pg_advisory_xact_lock(hashtextextended('nexora:ai:quota', 0))`.
2. Count reservations in the rolling window for the user+assistant, then platform-wide; deny if either is at its limit.
3. Otherwise insert the reservation (stamped with the application clock) and commit.

Why this is safe: the lock lives in the database, so it serializes reservations from every instance and process; it is released automatically on COMMIT, ROLLBACK or disconnect (a crashed instance cannot hold it); under READ COMMITTED every
statement after the lock sees all previously committed reservations, which is exactly the property count-then-insert needs. `lock_timeout` (4 s) is deliberately shorter than the Prisma transaction timeout (8 s):
without it a blocked reservation cannot be cancelled and requests hang (observed when the mutation was applied; section 7). The only raw SQL are those two parameterless statements, isolated in the quota service
(guard test: no raw SQL anywhere else in `lib/intelligence`, none in any tool module, none with interpolation).

Alternatives rejected: a counter table with fixed windows (changes the rolling 24-hour semantics; brief item 8); `SERIALIZABLE` with retries (more moving parts, retry storms); optimistic conditional insert (not safe under READ COMMITTED without a lock);
Redis (not approved, not needed); a per-user lock plus a global lock (two locks, ordering rules; the single lock is held for milliseconds).

## 3. Reservation lifecycle and accounting rule

| Event | Slot effect |
| --- | --- |
| Rate-limited, invalid body, unknown/foreign conversation, conversation full | none (rejected before any reservation) |
| Quota denied (user or platform) | none (nothing inserted, no usage row, provider not called) |
| Reservation made, provider call succeeds | **1 slot** |
| Reservation made, provider error / malformed response / timeout | **1 slot** (never refunded) |
| Tool-using turn with N provider calls | **N slots**, one reserved before each call |
| Quota exhausted between two calls of the same turn | earlier slots stay spent, the turn fails with 429, nothing is persisted |
| Process crash between reservation and provider call | 1 slot leaked, **expires on its own** 24 h after it was reserved (bounded, fail-closed) |
| Reservation cannot be made (DB error, lock timeout) | provider **not** called; generic 503 `provider_unavailable` |
| Usage (audit) write fails | **no effect on quota**; the answer still succeeds |

Rolling window: unchanged from AI-1 (24 h; lower bound inclusive; no upper bound on purpose so an instance with a fast clock can only make the quota stricter). Rows are purged after 48 h by `purgeExpiredAiData` (enforcement reads only 24 h).
Divergence check (brief item 6): enforcement reads only the ledger, the ledger row is inserted *before* the call, so **provider calls <= reservations always**; usage rows are an audit log and can only be fewer. A test asserts equality of reservations and provider calls across the whole suite, and `usage rows < reservations` after the failed-audit test.

API semantics preserved: quota denial is still HTTP 429 `quota_exceeded` with no extra body or hint (no limits, scope, remaining count, no `Retry-After`). New: a failed reservation is HTTP 503 with the existing generic code `provider_unavailable` (the UI already shows "assistant temporarily unavailable"); the internal code `quota_unavailable` never leaves the server.
One precedence change: ownership checks (404 / 409) now run before the quota reservation, so a request that cannot proceed does not spend a slot.

## 4. Exact schema / migration changes

One additive migration, `20261206090000_ai_quota_reservations`: one table `AiQuotaReservation` (`id`, `assistant`, `userId`, `reservedAt`), two indexes (`userId, assistant, reservedAt` and `reservedAt`), and a backfill
(`INSERT … SELECT` of the last 24 h of `MODEL_CALL` rows of `AiUsageRecord`, so the deploy does not grant a fresh daily allowance; tested). **No foreign key** (so no new coupling to any Commerce table; platform counts survive account deletion).
Nothing existing is altered or dropped; `AiConversation`, `AiMessage`, `AiUsageRecord` and their data are untouched. `schema.prisma` gains only the appended `AiQuotaReservation` model (no existing line changed; `prisma format` was not applied because it re-aligns two unrelated Commerce lines).

- **Ordering:** must sort after `20261205090000_ai_foundation` (needs enum `AiAssistant` and the usage table); independent of every Track A migration.
- **Rollback (forward-only policy):** `DROP TABLE "AiQuotaReservation";` after deploying the AI-1 application version; the AI-1 code counts `AiUsageRecord`, which was never modified, so it resumes with its original (race-prone) behavior. Documented in the migration header.
- **Verified:** all 18 migrations apply in order to an empty database (24 tables); the live schema-versus-database parity test (columns, types, nullability, defaults, indexes, FKs, CHECKs, enums) passes for the new table; all 16 Phase 4F migrations and the AI-1 migration are byte-identical to the AI-1 checkpoint (checksums pinned in tests); `prisma validate` valid; `prisma generate` output in sync.
- **Not verified:** `prisma migrate diff` could not run (the Prisma schema engine cannot be downloaded in this sandbox; same limitation as AI-1). The pre-merge step stays on the list.

## 5. Exact files changed (against the AI-1 commit `0322974`)

**Modified (15):** `lib/intelligence/orchestrator.ts` (reserve before every provider call; fail closed; old pre-check removed), `lib/intelligence/usage.ts` (ledger delegate in `AiDb`; `countModelCalls` removed; doc), `lib/intelligence/http.ts` (503 mapping with generic public code), `lib/intelligence/retention.ts` (purge reservations),
`lib/intelligence/rate-limiter.ts` (comment), `prisma/schema.prisma` (+22 appended), `scripts/ai-purge-expired.ts` (comment), `.env.example` (wording), `docs/nexora-intelligence.md` (new section 13.1; the AI-1 quota sentence is annotated, not deleted), `docs/roadmap.md`, `docs/track-b-parallel-execution.md`,
and four test files: `tests/intelligence-guards.test.ts`, `tests/integration/ai-schema-parity.test.ts` (3 to 4 AI tables), `tests/integration/intelligence-db.test.ts` (the global-ceiling test now seeds the ledger; ledger cleanup), `tests/checkout-4e-guards.test.ts` (allow-list gains the new migration, as designed).
**Added (6):** `lib/intelligence/quota.ts`, `prisma/migrations/20261206090000_ai_quota_reservations/migration.sql`, `tests/intelligence-quota.test.ts`, `tests/integration/intelligence-quota-db.test.ts`, `tests/helpers/quota-harness.ts`, `tests/helpers/quota-worker.ts`. **Deleted:** none. `CHECKPOINT_AI1.md` is unchanged (historical).
No Commerce, auth, payment, cart, checkout, address, support, notification or admin file was touched (verified by diff). **No new dependency** (`package.json`/lockfile unchanged).

## 6. Concurrency and quota tests (PostgreSQL; all pass)

Harness: three independent application instances (own pool = separate database sessions, own rate limiter, own provider object), real handlers and orchestrator, a **private schema** per file (platform-wide counts start from a known state; other test files run in parallel against the same database).
The brief's "separate in-memory rate limiters" is covered twice: permissive per-instance limiters (the daily quota holds when the per-minute limiter does nothing) and **real separate Node processes** each with its own real in-memory limiter.

| # | Test | Result |
| --- | --- | --- |
| 1 | Two simultaneous requests, one remaining user slot, on two instances, 12 trials: exactly 1 x 200 + 1 x 429 each time, 2 provider calls in total per trial | pass |
| 2 | 40 users on 3 instances race for the last 5 platform slots: exactly 5 x 200, 35 x 429, 5 provider calls, ledger +5 | pass |
| 3 | One user, 30 concurrent requests over 3 instances, quota 5: 5 provider calls | pass |
| 4 | **3 real OS processes** x 8 concurrent requests, quota 5: 5 provider calls, 5 x 200, 19 x 429 | pass |
| 5 | Failed `AiUsageRecord` insert: sequential (statuses 200,200,200,429,429,429) and 12 concurrent over 3 instances (3 provider calls); audit rows really absent (0), ledger exact | pass |
| 6 | Provider error, timeout, success, error each cost exactly 1 slot (4 provider calls, 4 ledger rows, usage outcomes PROVIDER_ERROR, PROVIDER_TIMEOUT, SUCCESS, PROVIDER_ERROR); the next request is rejected before the provider and writes nothing | pass |
| 7 | Success reaching the boundary: 3 successes, then 4 rejected before the provider; no extra ledger or usage rows | pass |
| 8 | Quota is per user AND per assistant (admin bucket independent of customer bucket and of other users) | pass |
| 9 | Tool-using turn costs 2 slots; exhaustion mid-turn gives 429, only 1 provider call of that turn, nothing persisted; a looping model cannot exceed quota 1 | pass |
| 10 | Ledger unreachable: 503 `provider_unavailable`, 0 provider calls, 0 reservations | pass |
| 11 | Lock held by another session: request fails closed after about 4 s (3.5 s to 7.5 s asserted), 0 provider calls, nothing leaked; afterwards the same user proceeds with exactly 1 reservation | pass |
| 12 | **No divergence:** reservations equal provider calls exactly over the whole file (more than 40 calls); usage rows never exceed reservations and, after test 5, are strictly fewer | pass |
| 13 | Rolling window: inclusive lower bound (exactly 24 h still counts, +1 ms ages out), one slot at a time, separate assistant bucket, platform window | pass |
| 14 | A reservation stamped slightly in the future (fast-clock instance) still counts | pass |
| 15 | Retention purges reservations after 48 h only (49 h gone; 47 h and 1 h kept) | pass |
| 16 | Migration backfill: copies exactly the recent `MODEL_CALL` rows (not old, not `TOOL_CALL`), same timestamps, usage history untouched, and the quota denies at once (no fresh allowance after deploy) | pass |

Unit tests (`tests/intelligence-quota.test.ts`, 10, no database): exact step order (lock before counts before insert), window arguments, boundary at limit-1 and limit for both scopes, rejection on any step failure, denied reservation never calls the provider or touches other tables,
failed reservation fails closed without leaking the raw error, HTTP 429/503 bodies reveal nothing (no "quota", "ledger", "lock", "limit", "scope", no `Retry-After`), configuration mapping. Guards: no raw SQL outside `quota.ts`, migration only touches AI objects, AI-1 migration pinned.
**Flakiness:** the concurrency file was run 8 more times consecutively (16/16 each, 128/128), and it also ran in parallel with the other integration files in the full runs.

## 7. Do the tests bite? (mutation checks)

Each protection was removed in turn and the quota tests were re-run; every mutation was detected: advisory lock removed (9 tests fail: the race returns); platform ceiling ignored (5); per-user limit ignored (12); user count ignoring the assistant (3); exclusive window bound (2);
reservation failure proceeding instead of failing closed (5); reserving once per turn instead of per provider call (2); backfill disabled (1); **`lock_timeout` removed: the suite hangs** (killed at 120 s), which is how the 4 s / 8 s ordering requirement was discovered and documented.

## 8. Existing regression tests and gates (what ran, final tree, `SEED_PASSWORD` set)

Environment: Node v22.23.5 sandbox, PostgreSQL 16 installed locally, fresh database with all 18 migrations. Two shards (the two globs of `npm test`) because of the 300 s tool limit.

| Run | Result |
| --- | --- |
| Unit shard (`tests/*.test.ts`) | **870 tests, 870 pass, 0 fail** |
| Integration shard (`tests/*/*.test.ts`, PostgreSQL) | **286 tests, 286 pass, 0 fail** |
| Total | **1,156 tests, 0 failures** (AI-1: 1,128; +28 = 10 quota unit tests, 2 guards, 16 PostgreSQL tests) |
| `tsc --noEmit` | exit 0 |
| `eslint .` | exit 0 |
| `prisma validate` | valid |
| `prisma generate` | succeeds; generated client in sync (includes `AiQuotaReservation`) |
| Migration parity (live DB vs schema) | pass (7 parity tests incl. the new table); `prisma migrate diff` not run (engine unavailable) |
| `next build` (no `NEXORA_AI_*` set, with the existing `NEXT_PUBLIC_APP_URL` rule satisfied) | success; AI routes and pages in the route table |
| Real Next dev server, real session cookie, 10 truly concurrent `curl` requests, quota 3 | 3 x 200, 7 x 429; an 11th request: 429 `{"error":{"code":"quota_exceeded"}}`; ledger 3 rows, `MODEL_CALL` usage 3 rows |

**Not run / limits of the evidence:** no browser testing; the "separate instances" are separate connection pools and separate OS processes on one machine against one PostgreSQL server (not separate hosts, not a replica, not behind PgBouncer; transaction-level advisory locks should also work with transaction-mode pooling, but that is untested);
no load or throughput test of the single lock; no run against a managed PostgreSQL; `prisma migrate diff` not run; the baseline without `SEED_PASSWORD` still shows the one environment-dependent `seed-admin` failure documented at AI-1.

## 9. Compatibility implications for Track A

- No Commerce model, file, route or behavior changed. `schema.prisma`: only an appended model; **no new link to `User`** (AI-1's one coupling, `AiConversation.userId`, is unchanged).
- Migration `20261206090000_ai_quota_reservations` is independent of Track A migrations; the 4E guard's `LATER_PHASE_MIGRATIONS` allow-list now lists two Track B entries and **must also list Track A's** at integration (trivial array merge).
- The reservation transaction holds one database connection for a few milliseconds (up to 4 s in the worst contention or lock-timeout case). Pool sizing at deployment should allow for concurrent AI requests plus Commerce traffic; Track A's Paymob or admin work does not use this lock and cannot be blocked by it.
- The advisory-lock key `'nexora:ai:quota'` is namespaced; Track A must not reuse it if it adopts advisory locks.
- `lib/rate-limit.ts`, `lib/env.ts`, `proxy.ts`, `auth*`, i18n files: untouched.

## 10. Known trade-offs of the design (stated plainly)

1. One advisory lock serializes all reservations platform-wide (milliseconds each; adequate at this scale; shard by user with a separate bounded global counter if volume ever reaches hundreds per second).
2. A crash between reservation and call, or mid-turn exhaustion, spends slots without a completed answer (bounded by the 24 h window; the safe direction).
3. A tool-using turn now costs several slots, so a user's daily "turns" can be fewer than their daily "calls" (this was always the accounting unit, now actually enforced).
4. The per-minute limiter is still per instance (unchanged); the daily quota no longer depends on it.
5. Quotas count calls, not money; a spend ceiling in currency is still AI-8 scope.

## 11. Remaining production blockers (unchanged by AI-1.1 except quota reliability, now solved)

Owner provider decision and adapter; data-processing agreement and legal review; shared store for the per-minute limiter if more than one instance runs; scheduler for `scripts/ai-purge-expired.ts`; Commerce Phase 9; Track A and Track B complete, merged and validated by Track C;
AI-8 adversarial suites against a real provider; permission model (ADR-AI-007); browser and visual QA; a throughput test of the reservation lock before launch; `prisma migrate diff` on the merged history; a money-denominated spend ceiling and alerting.

## 12. Checkpoint archive

`Nexora_TRACKB_AI1_1_checkpoint.zip`: the complete tree including `.git` (baseline, AI-1 and AI-1.1 commits on branch `track-b/ai-1.1-quota-hardening`) and the regenerated `lib/generated/prisma`. Excluded: `node_modules`, `.next`, build output, real `.env` files, secrets, database dumps, temporary files. Its SHA-256 is reported in the delivering message (a file cannot contain its own hash).
