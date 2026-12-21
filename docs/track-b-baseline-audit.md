# Track B / AI-1: Phase 4F baseline audit

Produced before any AI-1 code was written. It records what was **verified** in the supplied `Nexora_PHASE4F_checkpoint.zip`,
separately from what is **proposed** and what remains **unresolved**. Nothing in this file was copied from the AI-0 audit
without being checked again against the Phase 4F code; where the AI-0 statement still holds it says so and names the file.

Legend: **Verified** = read in, or executed against, this repository. **Proposed** = a design choice made in AI-1 (and
documented as such). **Unresolved** = needs an owner decision or depends on Track A; AI-1 does not assume an answer.

## 1. Baseline integrity (Verified)

| Item | Result |
| --- | --- |
| Archive | `Nexora_PHASE4F_checkpoint.zip`, SHA-256 `5edd113ce9019975e59c83aca24195db74077715aab1b9a2ed2bc59d2e435fe2`; 535 files (694 archive entries including directories); preserved unchanged |
| Git history | None (no `.git` in the archive). A clean repository was initialised from the archive and the baseline committed unmodified (`e2baad3`) before branch `track-b/ai-1-foundation` was created |
| Tracked vs shipped | 507 files are tracked once `.gitignore` is applied. The other 28 files are `lib/generated/prisma/**`, which the archive ships although it is git-ignored. `prisma generate` against the baseline schema reproduces that directory byte for byte (`diff -r` clean) |
| Stack | Next.js `^16.4.6`, React 19.2.4, Prisma `^7.9.1` (driver adapter `pg`), Auth.js `next-auth ^5.0.0-beta.32`, Zod `^4.6.7`, TypeScript 5, tests on the Node test runner via `tsx` |
| Database | 20 tables, 16 migrations; applied in order to an empty PostgreSQL 16 database without error (23 tables after AI-1) |
| Baseline tests | `npm test` with a PostgreSQL database: **999 tests, 998 pass, 1 fail**. The one failure is `tests/seed-admin.test.ts`, which requires `SEED_PASSWORD` (12+ characters) in the environment; with it set that file passes (re-run alone). With it set the baseline is the documented 1000/1000. This is an environment precondition, not a defect |
| Baseline static gates | `tsc --noEmit` exits 0 |

## 2. AI-0 assumptions re-checked against Phase 4F (Verified)

| AI-0 statement (`docs/nexora-intelligence.md`) | Phase 4F finding |
| --- | --- |
| Single `ADMIN` role, no finer permissions (7.4) | Holds. `lib/auth-utils.ts` `isAdminRole`; `User.role` is a string. AI-1 therefore authorizes admins by that one check and defines no permission model (ADR-AI-007 stays open) |
| Admin identity is re-read from the database, not trusted from the JWT (7.3) | Holds. `requireAdminPage` (`lib/admin-guard.ts`) and the admin API routes re-read the role. AI-1 reuses `isAdminRole` and the same discipline (fresh read per request and per tool call) |
| Rate limiting is per-instance, in memory, synchronous (7.4) | Holds, and the file says so itself (`lib/rate-limit.ts`). It is also fail-open on internal error. AI-1 puts an async interface in front of it and adds persisted daily quotas that are shared across instances |
| Observability is a minimal sanitized logger | Holds. `reportServerError(event, context, error)` logs only the event, scalar context, the error class and a short code; no structured success logging, no metrics, no tracing. AI-1 uses it for errors and fills the cost/volume gap with `AiUsageRecord` |
| Secrets are validated in `lib/env.ts` | Holds, but that file is shared with Commerce phases. AI-1 keeps its own validated configuration in `lib/intelligence/config.ts` to avoid editing it |
| Human support (`SupportConversation`/`SupportMessage`) is separate (ADR-AI-008) | Holds and is now enforced: AI storage is three new tables with no relation to the support tables; a guard test forbids the core from naming them |
| Order, cart, catalog, address data exist as domain services | Holds. Catalog reads live in `lib/actions/product.actions.ts`; order logic in `lib/actions/order.actions.ts` and `lib/commerce/*`. AI-1 reads none of it except two public shipping constants from `lib/commerce/money.ts` |
| The storefront proxy gates by session, not by role | Holds (`proxy.ts`; matcher excludes only `api/auth`, static assets). Every non-listed path, including `/api/ai/*`, requires a signed-in session before a handler runs. The route handlers still re-verify (the proxy decodes the JWT, it does not check the database). `isPublicStorefrontPath` was **not** widened |
| Existing API routes authenticate themselves | Holds (`app/api/support/*`, `app/api/admin/*`). AI-1 follows the same pattern and is stricter (database-derived principal) |

## 3. Existing services and checks AI should reuse (Verified)

| Capability | Where | AI-1 use |
| --- | --- | --- |
| Admin role predicate | `lib/auth-utils.ts` `isAdminRole` | reused by `principal.ts` |
| Session | `auth()` in `auth.ts` | read only in the server-only composition root `runtime.ts` |
| Locale | `lib/i18n-server.ts` `getLocale` | reply language; client cannot choose |
| Rate limiter | `lib/rate-limit.ts` `consumeRateLimit` | wrapped by `AiRateLimiter`; not edited |
| Error logging | `lib/observability.ts` `reportServerError` | provider/tool/persist failures |
| Admin page guard | `lib/admin-guard.ts` `requireAdminPage` | admin chat page |
| Shipping constants | `lib/commerce/money.ts` | the one sample customer tool |

## 4. Data readiness for AI (Verified)

- **Exists:** catalog, variants, stock, orders and items (snapshots), payments and events, coupons, inventory transactions, admin
  audit events, notifications, human support threads, the address book.
- **Missing (unchanged from AI-0):** product cost, supplier, lead time, MOQ, structured specifications, aliases, store policy
  content, refund fields, a permission model finer than `ADMIN`. None is assumed by AI-1.
- **Depends on Track A:** Paymob (Phase 5) payment/refund semantics, Admin Core (6) decisions on cost/supplier/permissions,
  Notifications (7), Customer Support (8) hand-off policy. AI-1 reads none of them, so none can break it.

## 5. Existing behavior AI-1 must not alter (Verified, and guarded)

Checkout, order creation, Paymob, pricing, cart, inventory, address and support behavior. Enforced by: no edit to any of those
files (`git diff` against the baseline lists only the files in `CHECKPOINT_AI1.md`); a guard test that fails if any Commerce,
payment, cart, address, auth or support module mentions the Intelligence core; and an integration test that row-counts 13
Commerce/support tables around a full chat flow.

## 6. Limitations found in the baseline that shape AI-1 (Verified)

1. No scheduler or job runner exists (retention is therefore a script, not a daemon).
2. No shared store for rate limits (so persisted, database-backed daily quotas carry the shared-across-instances guarantee).
3. `lib/env.ts`, `lib/rate-limit.ts`, `proxy.ts`, `lib/auth-utils.ts` are likely Track A touch points; AI-1 edits none of them.
4. The generated Prisma client is git-ignored but shipped in checkpoints; AI-1 regenerates it from the schema.
5. `prisma migrate` cannot download its schema engine in the sandbox used for this work (no access to `binaries.prisma.sh`), so the
   migration was written by hand in Prisma's output style and verified by applying it, by structural tests and by a live catalog
   comparison (see `CHECKPOINT_AI1.md`); regenerating it with `prisma migrate diff` is listed as a pre-merge step.

## 7. Proposals (not facts) made by AI-1

AI-1 introduced these; each is documented where it lives: conversation retention of 30 days; usage retention of 365 days; daily
call quotas of 100 (customer) and 300 (admin) per user and 5,000 platform-wide; one-thread-per-(assistant, user) ownership model;
`/api/ai/{customer|admin}/*` routes; `/account/assistant` and `/admin/assistant` pages; `NEXORA_AI_*` variables.

## 8. Unresolved decisions (not made here)

1. Commercial provider (see `docs/nexora-intelligence-provider-evaluation.md`).
2. Production rate-limit store (Redis or alternative) and whether the app runs on more than one instance.
3. Permission model beyond `ADMIN` (ADR-AI-007).
4. Whether anonymous visitors may use the Customer assistant (needs a public route and a session design; AI-2).
5. Retention periods and the data-processing agreement with the chosen provider.
