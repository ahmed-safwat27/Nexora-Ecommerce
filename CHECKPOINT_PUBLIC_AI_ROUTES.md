# Checkpoint: Track A compatibility patch, public Customer AI routes

Built on `Nexora_PHASE6_1_checkpoint.zip`, SHA-256 `4dc1b51775ad9eb72f024acec5d71fcc8ae07627dd85b2cb2e8f273ee7fa93fb` (verified against the
file before starting). Branch `track-a/public-ai-route-compatibility`; baseline tag `phase6.1-checkpoint` (commit `5b5a569`). Track B
was not merged and none of its files were used or changed. Phase 7 was not started. All previous archives are unchanged.

The ZIP and Git bundle hashes cannot be stored inside the archive. They are in the delivery message and in
`SHA256SUMS_PUBLIC_AI_ROUTES.txt`.

**This patch does not make anonymous AI work end to end.** It only stops the sign-in redirect for three exact paths. The page and
handlers belong to Track B and are not in this baseline.

## 1. Confirmed issue and inspection

`proxy.ts` lets a signed-out request through only if `isPublicStorefrontPath()` (`lib/auth-utils.ts`), the auth/API-auth routes or the
Paymob webhook exception match; everything else redirects to `/auth/signin`. The three AI paths were not in the policy, so they
redirected. Existing convention: exact string comparisons for API paths (`/api/locale`, `/api/search`), prefixes only for catalog
sections and assets. The proxy matcher and `trailingSlash` configuration are unchanged; Next.js `skipTrailingSlashRedirect` is not
set.

## 2. Exact change

Files changed:

- `lib/auth-utils.ts`: 8 lines added to `isPublicStorefrontPath()`.
- `tests/public-ai-routes.test.ts`: new.
- `docs/track-a-public-ai-route-compatibility.md`: new.
- `docs/release-readiness.md`: integration-dependency section added.
- `CHECKPOINT_PUBLIC_AI_ROUTES.md`: this file.

Public paths added (exact string comparison, no prefix, no regex): `/assistant`, `/api/ai/public/chat`, `/api/ai/public/session`.

Not changed: `proxy.ts`, `auth.config.ts`, any authentication configuration, the Paymob webhook exception, AI tool registries,
services or components (none exist here), dependencies, Prisma schema and migrations.

## 3. Proof that neighbouring routes remain protected

1. Differential check: the old policy (from the baseline tag) and the new one were compared over 1,274,842 generated paths (up to four
   segments drawn from 29 names, with and without a trailing slash, including `Assistant`, `CHAT`, `%2F`, `.`, `ai`, `public`, `admin`,
   `account`, `checkout`, `order`, `payments`). Exactly three paths differ: the three approved ones.
2. Tests on the policy and on the real `proxy.ts` (section 5).
3. HTTP smoke test against the production build, signed out (curl, no browser):

| Path | Result |
| --- | --- |
| `/assistant`, `/api/ai/public/chat` (GET and POST), `/api/ai/public/session` | 404 (no handler in this baseline; **no** sign-in redirect) |
| `/assistant/private`, `/api/ai/private/chat`, `/api/ai/admin`, `/api/ai/public/chat/extra` | 307 to `/auth/signin` |
| `/checkout`, `/order/1`, `/account`, `/admin`, `/api/admin/products` | 307 to `/auth/signin` |
| `/` | 200 |

## 4. Feature-flag behaviour

The allow-list is not an enablement switch. With Track B absent the three paths answer 404 as shown. When Track B is integrated, its
handlers remain responsible for the AI feature flags (disabled by default), server-side anonymous identity, anonymous quotas,
request validation, same-origin checks, tool authorization, output validation and rate limits. Nothing here bypasses or replaces any of
them.

## 5. Tests and results

Commands (PostgreSQL 16, Node 22; `source env.sh` provides the disposable test database variables):

| Command | Result |
| --- | --- |
| `npx tsx --test tests/public-ai-routes.test.ts tests/auth-utils.test.ts tests/public-api.test.ts` | 27 tests, 27 pass |
| `npm test` with PostgreSQL | 1350 tests, 282 suites, 1350 pass, 0 fail, 0 cancelled, 0 skipped; no `not ok` lines (Phase 6.1: 1337) |
| `npm test` with no database variables | 908 tests, 901 pass, 0 fail, 7 skipped suites with explicit reasons; no `not ok` lines |
| Phase 5.1 preservation, Paymob integrity, refund race, refund operation and reconciliation constraint suites, run alone | 71 tests, 71 pass |
| `npx tsc --noEmit` | exit 0 |
| `npx eslint .` | exit 0 |
| `npx prisma validate` | valid |
| `npm run build` (`next build`) | exit 0 |

New tests: 13 (5 on the path policy, 8 on the real `proxy.ts`). The proxy tests call the exported proxy function with signed-out
`NextRequest`s, so redirects are observed rather than inferred from source text; only `server-only` is stubbed. Limits: no Next.js server
is started inside the test, no session cookie is sent (signed-in behaviour is unchanged by construction), and Track B handlers are not
tested. **No browser test was run.** The curl check in section 3 is an HTTP check only.

Mutation check of the new tests: 7 variants of the policy were each detected: prefix match on chat, prefix on `/api/ai/public/`,
prefix on `/assistant`, the whole `/api/ai/` namespace, chat removed, session removed, case-insensitive match. The source was restored
afterwards (diff of 8 inserted lines).

## 6. Remaining dependency on Track B

The Track B AI-2 checkpoint must be integrated (page, public handlers, flags, anonymous identity, quotas). After integration, run a
signed-out end-to-end check with flags on and off. Until then end-to-end anonymous AI is unverified.

## 7. Status by category

**Implemented and verified (automated tests, mutation tests, HTTP smoke check):** exact-path public policy, protection of neighbouring
routes, unchanged webhook exception and storefront routes.

**Implemented but externally unverified:** anonymous Customer AI end to end (needs Track B).

**Deliberately deferred:** everything in Track B; Phase 7; Phase 8.

**Blocked by environment:** nothing new (`prisma migrate diff` remains unavailable, as in Phase 6.1; no migration changed).

**Owner decisions required:** none for this patch. The Phase 6.1 decisions (refund correction path, second approver, retention) remain open.
