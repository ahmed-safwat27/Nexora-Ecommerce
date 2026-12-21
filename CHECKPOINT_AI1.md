# Checkpoint AI-1: Intelligence Core Foundation (Track B)

**Status: AI-1 foundation implemented and verified in a sandbox. It is NOT production-ready.** No real model provider exists, the
production rate-limit store, the retention scheduler and the Track A/Track C gates are all open (section 11). With every `NEXORA_AI_*` flag off
(the default) the application behaves exactly as at Phase 4F and needs no AI configuration or credentials.

- Baseline: `Nexora_PHASE4F_checkpoint.zip`, SHA-256 `5edd113ce9019975e59c83aca24195db74077715aab1b9a2ed2bc59d2e435fe2` (preserved, untouched).
- Git: the archive had no history; a repository was initialised and the unmodified baseline committed (`e2baad3`, branch `main`); all work is on
  `track-b/ai-1-foundation`. Nothing was merged into, or overlaid on, Track A.
- Scope: AI-1 only. No AI-2 or later work was started.

## 1. What was audited

`docs/track-b-baseline-audit.md` is the factual report (verified facts, separated from proposals and unresolved decisions). Read: `CHECKPOINT_PHASE4F.md`,
`CHECKPOINT_AI0.md`, `docs/nexora-intelligence.md`, `docs/nexora-intelligence-data-readiness.md`, `docs/roadmap.md`, `docs/architecture.md`,
`docs/release-readiness.md`, `README.md`, `prisma/schema.prisma`, the 16 migrations, `auth.ts`, `auth.config.ts`, `proxy.ts`, `lib/auth-utils.ts`,
`lib/admin-guard.ts`, `lib/rate-limit.ts`, `lib/observability.ts`, `lib/env.ts`, `lib/security-headers.ts`, the support, notification, catalog and admin API routes
and actions, the account/admin layouts and the existing test conventions. The baseline was also *executed*: tests, `tsc`, `prisma generate` (byte-identical
to the shipped client) and all 16 migrations on PostgreSQL 16. Every AI-0 assumption was re-checked against Phase 4F (table in the audit). No AI-0 assumption was found false.

## 2. What was implemented

| Area | Implementation |
| --- | --- |
| A. Provider abstraction | `ModelProvider` interface (`generate`, capabilities); `FakeProvider` (deterministic, scriptable, simulates errors, hangs, markup, huge output); hard timeout + `AbortSignal` + response validation (`callProvider`); closed error codes with fixed messages (`normalizeProviderError`); validated server-side config with per-assistant model profiles and optional pricing. **No commercial provider selected**; `NEXORA_AI_PROVIDER` accepts only `none`/`fake`, and `fake` is refused when `NODE_ENV=production` |
| B. Assistant boundaries | Separate `customer` and `admin` tool registries (a registry refuses the other assistant's tool; lookups cannot hit prototype keys); separate conversations keyed by `(assistant, user)`; no tool results or other conversations ever enter a prompt; `Principal` is server-derived (session id + fresh DB role) and is a branded type, so services cannot be handed a bare client id |
| C. Tool pipeline | assistant boundary, registry lookup, fresh principal check, strict-schema argument validation, tool authorization, timed execution, output-schema validation, size limit, provenance envelope, usage row. Only execution touches a domain service. Read-only tools only; no SQL or DB access in any tool module (guard-tested). Sample tools: customer `getShippingPolicy` (public constants from `lib/commerce/money.ts`), admin `getAssistantStatus` |
| D. Conversation + usage | `AiConversation`, `AiMessage`, `AiUsageRecord` (separate from `SupportConversation`/`SupportMessage`); ownership in every query; atomic sequence numbers; per-call usage and estimated cost; retention (30 days conversations, 365 days usage, configurable), owner deletion, user-deletion cascade, `purgeExpiredAiData` + `scripts/ai-purge-expired.ts` |
| E. Security | strict request schema (role/userId/assistant/permissions fields rejected with 400); same-origin check on mutations; body size and content-type limits; fixed-message errors; output sanitization; system prompt built from closed inputs only; `AiRateLimiter` abstraction over the existing limiter; persisted daily per-user and platform quotas; no new infrastructure or dependency |
| F. Minimal UI | `/account/assistant` and `/admin/assistant` plus `components/intelligence/chat-panel.tsx`; both pages `notFound()` unless the flags are on (checked before auth); not linked from any navigation; plain-text rendering; labelled "preview"; English and Arabic strings kept in `lib/intelligence/ui-strings.ts` |

Provider evaluation: `docs/nexora-intelligence-provider-evaluation.md` (section 9 below).
Parallel-development plan: `docs/track-b-parallel-execution.md`. Documents amended with dated, history-preserving notes: `docs/roadmap.md`, `docs/nexora-intelligence.md`
(ADR-AI-012 annotated; new section 13), `docs/architecture.md`, `docs/release-readiness.md`, `README.md`, `CHECKPOINT_AI0.md` (addendum).

## 3. Exact files changed (against the baseline commit `e2baad3`)

**Modified existing files (11)**: `.env.example` (+33, an off-by-default `NEXORA_AI_*` section, no credential variable), `prisma/schema.prisma` (+117; see section 4),
`CHECKPOINT_AI0.md` (+10, addendum), `README.md`, `docs/architecture.md`, `docs/nexora-intelligence.md`, `docs/release-readiness.md`, `docs/roadmap.md` (dated amendments, nothing deleted from history),
and three **test-only** changes: `tests/checkout-4e-guards.test.ts`, `tests/integration/address-migration-db.test.ts`, `tests/integration/address-rollout-db.test.ts`
(they hard-coded "Phase 4D is the newest migration"; any later migration, including Track A's, would break them; see `docs/track-b-parallel-execution.md` section 2).
No source file of Commerce, auth, payments, cart, checkout, addresses, support, notifications or admin was modified. (`next-env.d.ts`, rewritten by `next build`, was restored to the baseline.)

**Added files (45)**:
- Core: `lib/intelligence/{types,config,config.server,errors,principal,prompts,context,sanitize,usage,conversations,retention,rate-limiter,orchestrator,http,runtime,ui-strings}.ts`,
  `lib/intelligence/provider/{types,call,fake,index}.ts`, `lib/intelligence/tools/{types,define,registry,pipeline}.ts`, `lib/intelligence/customer/tools.ts`, `lib/intelligence/admin/tools.ts`
- Routes and UI: `app/api/ai/[assistant]/chat/route.ts`, `app/api/ai/[assistant]/conversations/route.ts`, `app/api/ai/[assistant]/conversations/[id]/route.ts`,
  `app/(root)/account/assistant/page.tsx`, `app/(root)/admin/assistant/page.tsx`, `components/intelligence/chat-panel.tsx`
- Database: `prisma/migrations/20261205090000_ai_foundation/migration.sql`; script `scripts/ai-purge-expired.ts`
- Tests: `tests/intelligence-core.test.ts`, `tests/intelligence-pipeline.test.ts`, `tests/intelligence-http.test.ts`, `tests/intelligence-guards.test.ts`, `tests/helpers/intelligence.ts`,
  `tests/integration/intelligence-db.test.ts`, `tests/integration/ai-schema-parity.test.ts`
- Docs: `docs/track-b-parallel-execution.md`, `docs/track-b-baseline-audit.md`, `docs/nexora-intelligence-provider-evaluation.md`, `CHECKPOINT_AI1.md`

## 4. Database / schema changes

One additive migration, `20261205090000_ai_foundation`: 4 enums (`AiAssistant`, `AiMessageRole`, `AiUsageKind`, `AiCallOutcome`), 3 tables, 7 indexes (incl. one unique), 3 foreign keys,
5 CHECK constraints. Nothing existing is altered or dropped. The only link to existing data is `AiConversation.userId -> User.id ON DELETE CASCADE`. In `schema.prisma` the only edit to
an existing model is the **one back-relation line** in `User` (`aiConversations AiConversation[]`, no column), plus the AI block appended at the end. All 16 earlier migrations are
byte-identical (SHA-256 pinned by a guard test). Rollback SQL is in the migration header (forward-only policy, discards AI data).

| Table | Why it exists | Notes |
| --- | --- | --- |
| `AiConversation` | one thread per `(assistant, user)` | `expiresAt` retention deadline; indexed by owner and by expiry |
| `AiMessage` | user text and sanitized assistant text only | unique `(conversationId, seq)`; CHECK 1 to 10,000 characters; tool arguments/results never stored |
| `AiUsageRecord` | one row per model call and per tool call | metadata only, no content; `userId` has no FK so cost records survive account deletion; conversation link SET NULL |

Not verified: the migration was written by hand (the Prisma schema engine cannot be downloaded in the sandbox). It was verified by applying all 17 migrations to an empty database,
by `tests/integration/ai-schema-parity.test.ts` (columns, types, nullability, defaults, enums, indexes, FKs and ON DELETE, CHECKs; proven able to fail by two injected defects), and by `prisma validate`.
**Pre-merge step still owed:** run `prisma migrate diff` (migrated DB to merged schema, expecting an empty diff) wherever the schema engine is available.

## 5. New dependencies

**None.** `package.json` and the lockfile are unchanged (Zod, `pg` and the Node test runner were already present). A guard test fails if an AI SDK, Redis client or vector database is added.

## 6. Tests executed (exact)

Environment: Node v22.23.5 sandbox, PostgreSQL 16.x installed locally, `SEED_PASSWORD` set (required by the existing `seed-admin` test), fresh database with all 17 migrations. Run in two shards because of the 300 s tool limit;
the shards are exactly the two globs of `npm test` (`tests/*.test.ts`, `tests/*/*.test.ts`).

| Run | Result |
| --- | --- |
| Unit shard (`tests/*.test.ts`) | **858 tests, 858 pass, 0 fail** |
| Integration shard (`tests/*/*.test.ts`, PostgreSQL) | **270 tests, 270 pass, 0 fail** |
| Total | **1,128 tests, 0 failures** (Phase 4F baseline: 1,000; 128 added by Track B) |
| `tsc --noEmit` | exit 0 |
| `eslint .` | exit 0, no warnings |
| `prisma validate` | valid |
| `next build` (no `NEXORA_AI_*` variables set at all) | success; the 3 API routes and 2 pages are in the route table. Needs the existing `NEXT_PUBLIC_APP_URL` (public HTTPS) rule satisfied, as at baseline |

Honest notes on the runs: (1) the baseline shows 999/1000 without `SEED_PASSWORD`, an environment precondition (re-run alone, passes). (2) Both shards were run on the final committed tree (static gates, client regeneration and the unit shard first, then the integration shard). (3) Everything ran in a Linux sandbox with a locally installed PostgreSQL, not in the owner's environment. (4) **No browser testing**: the chat pages were fetched over HTTP only; layout, RTL rendering and keyboard use have not been seen.

Real-server smoke test (Auth.js session cookies minted with the test secret; not a committed test): production server with flags off: all `/api/ai/*` return 404, unauthenticated requests are redirected to sign-in by the existing proxy, storefront unaffected;
production server with flags on and the fake provider: refused, logged, 404; development server with both surfaces on: full customer and admin flows, cross-assistant and cross-user reads 404, ordinary user on the admin route 403, role-escalation body 400, cross-origin POST 403, usage rows as expected.

## 7. Acceptance criteria and security tests (all pass)

| # | Requirement | Evidence |
| --- | --- | --- |
| 1 | Fake provider executes a validated tool call end to end | `intelligence-db`: customer (`getShippingPolicy`) and admin (`getAssistantStatus`) flows; messages, usage rows and provenance asserted; also run on the real dev server |
| 2 | Unauthorized principals rejected before data access | pipeline tests with spies (wrong assistant, unknown tool, revoked admin, verifier failure, tool-level denial: **0 reads**); HTTP tests with a database that throws on any touch (no session 401, non-admin 403, flag off 404) |
| 3 | Customer A cannot read Customer B's conversation | read, continue, list, delete all return the same 404 as a non-existent id; B's thread unchanged; owner still reads it |
| 4 / 5 | Customer AI vs Admin AI conversations | same administrator account, both assistants: every cross read/continue/delete is 404 in both directions; service layer returns null; model context never contains another thread |
| 6 | Client-supplied role escalation rejected | `role`, `userId`, `assistant`, `permissions`, `principal`, `isAdmin` bodies all 400 with no provider call and no DB access; identity headers ignored; ordinary user on admin route 403; role in DB unchanged |
| 7 | Invalid tool input rejected | 13 malformed/smuggled argument shapes, including `userId`/`role`/SQL-looking strings: `invalid_input`, tool never runs, values not echoed; recorded as `TOOL_REJECTED` |
| 8 | Provider errors and timeouts handled safely | 503/502/504 mapping, hard timeout (also when the adapter ignores the abort signal), malformed provider response, tool loop cap; nothing persisted; secrets in provider errors never reach the response, log or DB |
| 9 | Usage persisted correctly | model and tool rows with tokens, latency, outcome and error code; cost from configured pricing (null when unpriced); first-turn rows linked to the new conversation; no content in any column |
| 10 | Feature flag off works without credentials | empty environment parses to disabled; all endpoints 404 touching nothing; `next build` with no AI variables; real production server with flags off |
| 11 | No Commerce regression | full existing suite green; row counts of 13 Commerce/support tables unchanged by a full chat flow; guard test: no Commerce, payment, cart, address, auth or support module references the core; no Commerce source file modified |
| 12 | Prompt injection cannot bypass authorization | customer message demanding an admin tool; injected text inside a tool *result* making an obedient model call an admin tool; identity smuggled in tool arguments; admin demoted between tool rounds; account deleted mid-turn: all end in rejected calls and **0 reads of the protected tool** |

Additional security coverage: output sanitization (HTML, scripts incl. unterminated, Markdown links/images, bidi overrides, control characters, length), per-minute rate limit with `Retry-After`, per-user and platform daily quotas, conversation and tool-call caps, concurrent turns never reuse sequence numbers, retention expiry/purge/cascade,
database CHECK constraints, cross-origin POST rejection, body size/type limits.

**Do the tests bite?** 15 deliberate mutations were applied one at a time and each was caught by at least one test: drop `userId` / `assistant` / expiry from the ownership filter; skip principal re-verification, the assistant boundary, input validation, output validation;
allow cross-assistant registry tools; make the body schema non-strict; remove the feature-flag gate, the same-origin check, the admin-role check, output sanitization, the daily quota; let delete ignore the owner. Two further defects injected into a copy of the migration (wrong `ON DELETE`, wrong column length) were caught by the parity test.
Defects found and fixed while testing: the strict-schema guard was ineffective under Zod's default JSON-Schema mode (now `io: "input"`); a deleted account mid-turn raised an unhandled foreign-key error (now a safe 500, nothing stored); first-turn usage rows had no conversation link (now linked).

## 8. Configuration reference

`NEXORA_AI_ENABLED`, `NEXORA_AI_CUSTOMER_ENABLED`, `NEXORA_AI_ADMIN_ENABLED` (all default `false`); `NEXORA_AI_PROVIDER` (`none`|`fake`); `NEXORA_AI_MODEL_CUSTOMER/ADMIN`; optional `NEXORA_AI_PRICE_{CUSTOMER|ADMIN}_{INPUT|OUTPUT}_MICROS_PER_MTOK`;
`NEXORA_AI_PROVIDER_TIMEOUT_MS` (20000), `NEXORA_AI_TOOL_TIMEOUT_MS` (10000), `NEXORA_AI_MAX_OUTPUT_TOKENS` (1024), `NEXORA_AI_MAX_TOOL_ROUNDS` (4), `NEXORA_AI_RETENTION_DAYS_CUSTOMER/ADMIN` (30), `NEXORA_AI_USAGE_RETENTION_DAYS` (365),
`NEXORA_AI_DAILY_CALLS_CUSTOMER/ADMIN` (100/300), `NEXORA_AI_GLOBAL_DAILY_CALL_CEILING` (5000). Invalid configuration fails closed to disabled. No credential variable exists.

## 9. Provider evaluation findings and the unresolved owner decision

`docs/nexora-intelligence-provider-evaluation.md` compares Anthropic, OpenAI, Google Gemini API and Mistral from official pricing and documentation pages read on 2026-12-05, with each claim tagged official / secondary / not verified. Findings: all four offer tool calling and schema-constrained output in some form;
prices for workhorse-tier models span roughly $0.50 to $10 per 1,000 typical turns; all offer no-training commercial terms with 30-day (OpenAI, Anthropic, Mistral) or 55-day (Gemini paid, by default) retention and zero-data-retention options on request or approval; EU-region processing is explicit only for Mistral and
regional options exist at +10% for OpenAI; **no source publishes an Egyptian-Arabic tool-calling comparison**, and independent Arabic studies are thin and mostly MSA, so quality on Egyptian dialect, code-switching and numerals must be measured on a Nexora evaluation set (method proposed, not run).
Not verified: latency for every vendor, streaming status for Anthropic and Mistral from official docs, Middle East region availability, SLAs, Mistral's conflicting price listings, Gemini ZDR. The document was written by an Anthropic model and says so. **No provider is chosen; the decision is the owner's.**

## 10. Compatibility risks with Track A

1. `prisma/schema.prisma`: one added line in `User` and an appended block. A Track A edit to `User` is a trivial text conflict (keep both). If Track A changes the `User` primary key type or table name, the AI migration's foreign key must change too (the only coupling).
2. Migrations: the AI migration is independent but sorts by timestamp; rename it (only while applied nowhere shared) if needed so it sorts last. The 4E guard's `LATER_PHASE_MIGRATIONS` allow-list will need **both tracks'** entries after the merge.
3. `.env.example`: both tracks add sections; keep both.
4. Principal derivation depends on `session.user.id`, `User.role` being a string and `isAdminRole` (`lib/auth-utils.ts`). A Track A permission model (Phase 6) or role change requires updating `lib/intelligence/principal.ts` (and ADR-AI-007).
5. Dependencies on stable APIs: `consumeRateLimit`/`RateLimitConfig`, `reportServerError`, `getLocale`, `requireAdminPage`, the shipping constants in `lib/commerce/money.ts` (a rename breaks the build loudly).
6. `proxy.ts` and the public-path list were not edited; if Track A makes `/api/*` public by default, `/api/ai/*` would still enforce its own session and principal checks.
7. The regenerated Prisma client (`lib/generated/prisma`, git-ignored but shipped in checkpoints) must be regenerated after the merge.
8. The three modified existing test files (above) will conflict if Track A edits the same assertions.

## 11. Remaining blockers and deliberately deferred work

**Blocking production (none solved by AI-1):** owner provider decision and adapter; data-processing agreement and legal review of cross-border transfer; shared rate limiting if more than one instance (per-minute limiter is per instance; daily quotas are already shared);
a scheduler running `scripts/ai-purge-expired.ts`; Commerce Phase 9; Track A and Track B complete and merged; Track C validation; AI-8 adversarial suites against a real provider; permission model (ADR-AI-007); browser/visual QA of the two pages.

**Deliberately deferred:** real provider adapter and evaluation run, streaming, anonymous visitors, page context, link/image allow-list, automatic retry/failover, money-denominated spend ceiling and alerting, business tools (AI-2 onward), navigation entry points, i18n dictionary integration.

**Known limitation:** with the flags off the two *pages* return HTTP 200 with no chat UI (Next streams the page behind the existing `loading.tsx` boundary before `notFound()` runs). The same happens for every existing `notFound()` page in the baseline (`/product/<missing>`, admin order and product edit pages, verified), so this is an app-wide trait, not AI-specific; the APIs return a true 404.

## 12. Complete vs deferred

Complete (for AI-1): provider abstraction, fake provider, config, both registries, pipeline, conversation/usage storage, retention, quotas, security boundary, sanitization, minimal flagged UI, tests, documentation, provider evaluation.
Not complete by design: everything in section 11.

## 13. Checkpoint archive

`Nexora_TRACKB_AI1_checkpoint.zip` contains the complete tree (including `.git` with the baseline commit and the `track-b/ai-1-foundation` branch, and the regenerated `lib/generated/prisma`, as earlier checkpoints shipped the generated client). Excluded: `node_modules`, `.next`, build output, real `.env` files, secrets, database dumps, temporary files.
