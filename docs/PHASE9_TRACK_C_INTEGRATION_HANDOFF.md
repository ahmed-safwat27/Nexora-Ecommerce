# Phase 9 → final Track C integration handoff

Audience: whoever merges the latest completed Track B checkpoint (AI-2.2) with the latest Phase 9 checkpoint. **Track B was not merged, read, or
modified in Phase 9.** Nothing here was tested against Track B code; the conflict list below is derived from which Track A files Phase 9 touched.

## 1. Identity
| | |
|---|---|
| Phase 8 base archive | `Nexora_PHASE8_checkpoint.zip`, SHA-256 `e63a7583c6388efa81c8dbbdc8580f2ec987ba1834126233cecb62ee9f82afe8` (verified) |
| Phase 8 base commit | `32798ee1f58995c2211427ab2e84a5c1c71a1777` (parent `13fd55a02483bfc52ab6f47173b058c376b7859e`), branch `track-a/phase-8-customer-support` |
| Phase 9 branch | `track-a/phase-9-qa-production-readiness`; the final checkpoint commit is tagged **`phase9-checkpoint`** (its hash is printed in `SHA256SUMS_PHASE9.txt` and in the delivery message; a commit cannot contain its own hash) |
| Phase 9 diff | `git diff --stat 32798ee..phase9-checkpoint` |

## 2. Database and migrations
* **No new migration. No migration file was edited** (`tests/migration-immutability-phase9.test.ts` freezes the SHA-256 of all 23).
* `prisma/schema.prisma` changed in **eight places only, schema-side, to match what the migrations already create**: `AdminAuditEvent.metadata` `@db.Json`→`@db.JsonB`;
  `updatedAt` gains `@default(now())` on `Category`, `Coupon`, `Payment`, `Product`, `ProductVariant`; `Cart` declares `@@index([userId], map: "Cart_userId_idx")` and
  `@@index([sessionCartId], map: "Cart_sessionCartId_idx")`. No model, enum or relation was added or removed. **Support models gained no AI relation.**
* Migration-name rule enforced by test: any migration added after Phase 8 must sort **after** `20261217091000_support_customer_conversations`. **If a Track B migration has an earlier timestamp**, do **not** edit an applied migration; if it was never applied anywhere, rename the directory; otherwise adjust the test's rule with a written justification.
* `tests/integration/schema-catalog-alignment-phase9.test.ts` derives its checks from `schema.prisma`, so it will automatically validate Track B's models too (`@updatedAt` defaults, Json column types, index names). A failure there after the merge is real drift in Track B's migrations or schema.
* The official `prisma migrate deploy` / `migrate diff` could **not** be run in Phase 9 (engine download blocked). The integrator should run both on the merged tree.

## 3. Shared service / platform changes (files Track B may also touch)
| File | Change | Merge note |
|---|---|---|
| `proxy.ts` | for **unauthenticated `/api/*`** that are not public: `401 {"error":"UNAUTHENTICATED"}` + `no-store` instead of a 307 to `/auth/signin` (inside the existing unauthenticated branch) | 3-line insertion; if Track B edited the same branch, keep both |
| `lib/auth-utils.ts` | **appended** `isApiPath()` and `UNAUTHENTICATED_API_BODY` at end of file. `isPublicStorefrontPath` and the three public AI paths were **not** touched | a textual merge should be clean; keep Track B's edits to the public-path list |
| `lib/security-headers.ts` | adds `NEXT_IMAGE_INLINE_STYLES`, `NEXT_IMAGE_STYLE_HASHES` and `style-src-attr 'unsafe-hashes' <2 hashes>` | Track B must not add `'unsafe-inline'`; any new inline style needs a class, not a hash |
| `lib/zod.ts` (new) | the **only** module allowed to import `"zod"`; sets `jitless` in the browser | **Likely conflict with Track B:** if any Track B file (e.g. under `lib/intelligence/`) does `import { z } from "zod"`, `tests/csp-phase9.test.ts` fails. Change it to `import { z } from "@/lib/zod"`; do not exempt the path |
| 7 files | `import { z } from "zod"` → `"@/lib/zod"`: `lib/validators.ts`, `lib/env.ts`, `lib/catalog-utils.ts`, `lib/notifications/definitions.ts`, `lib/support/validation.ts`, `lib/payments/providers/paymob-utils.ts`, `app/(root)/account/orders/page.tsx` | if Track B added env vars to `lib/env.ts` keep its additions and this import |
| `app/layout.tsx` | reads `x-nonce` and passes it to `ThemeProvider` | |
| `components/ui/image.tsx` | `objectFit` now a class (merged last), not an inline style | |
| **Deleted:** `app/(root)/loading.tsx`, `app/(root)/product/[slug]/loading.tsx` | so `notFound()`/`redirect()` yield real 404/redirect statuses | **Do not re-add a `loading.tsx` above any page that calls `notFound()`/`redirect()`** (`tests/http-status-phase9.test.ts` fails). If Track B's `/assistant` page needs a skeleton, put it in a `Suspense` **inside the page** below the status decision |
| `lib/i18n-dictionaries/en.ts`, `ar.ts` | 7 keys added after `filterByStatus` (`adminFilter*`) | additive |
| Admin pages, `components/checkout/checkout-form.tsx`, `app/(root)/cart/page.tsx`, `components/support/support-thread.tsx` | a11y/responsive fixes (labels, `grid-cols-1`, `tabIndex`, `role="log"` wrapper) | unrelated to Track B |
| `package-lock.json` | `cross-spawn` 7.1.2, `semver` 6.3.2/7.8.6, `minimatch` 11.0.19. `package.json` unchanged | **conflict-prone.** Resolve by taking Track B's `package.json`, regenerating with `npm install --package-lock-only`, then `npm update cross-spawn semver minimatch --package-lock-only`, `npm ci`, `npm audit` |
| `tests/public-ai-routes.test.ts` | "denied" is now path-aware: pages redirect to sign-in, `/api/*` answer 401 (`isDenied`) | Track B must keep **equivalent** coverage; do not revert to "redirects" for API paths |
| `scripts/ops-health-queries.sql`, `scripts/phase9-qa/*`, `docs/phase9-*.md`, `.gitignore` (+1 entry) | new | additive |

## 4. Public route behaviour (unchanged policy, now with JSON denial for APIs)
Exactly three AI paths are public, signed out: `/assistant`, `/api/ai/public/chat`, `/api/ai/public/session`. Phase 9 verified (real `proxy.ts`) that
`/api/ai`, `/api/ai/public`, `/api/ai/public/chat/extra`, `/api/ai/public/session/extra`, `/api/ai/admin`, `/assistant/x` stay protected: **pages redirect to sign-in, APIs now answer 401 JSON**.
Phase 9 contains **no AI route handler**, so the three paths return 404 from Track A (they pass the proxy; Track B supplies the handlers).
**Re-test after merge:** every Track B route under `/api/ai/*` other than the two public ones answers 401 JSON when anonymous and its own authorization otherwise; `/assistant/*` sub-paths redirect.

## 5. Rate-limit compatibility boundary
* Phase 9 did **not** modify `lib/rate-limit.ts` or any limiter, and did not touch `lib/intelligence/*`, AI models, quota reservation, AI scheduler or provider adapters.
* Track A's limiters are per-process memory (`consumeRateLimit(key, config)`), fail open above 50,000 keys, and key on `x-forwarded-for`. Track B's AI limiter is separate and must stay in its own namespace; it must not share Track A's `Map` or key names (`login:*`, `signup:*`, `support:*`, `search:*`, `locale:*`).
* If the owner chooses a shared PostgreSQL limiter (security review §8, recommended design), Track A's keys must be namespaced `trackA:` and Track B's `ai:`; the table must not carry AI quota state, which belongs to Track B's reservation logic.

## 6. Support / AI separation (verified in source, preserve it)
`SupportConversation`/`SupportMessage` have no AI field or relation; the only mention of Intelligence in the support code is a comment saying it has no access; no `lib/intelligence`, `app/assistant`
or `app/api/ai` exists in Track A. **No AI tool may read private support content; AI text must never be stored as an administrator-authored message; a human hand-off requires an owner-approved design** (owner decision #11).
Admin and customer support routes are protected (`/api/support/*` → 401 JSON anonymous).

## 7. Environment variables
**No variable was added, removed or renamed.** (Track B's AI variables will be new; add them to `lib/env.ts` or document them as directly read, and add them to the inventory in `docs/phase9-operational-readiness.md`.)

## 8. What the final integrator must re-run
1. `npm ci`, `prisma generate`, **official** `prisma migrate deploy` on an empty database, `prisma migrate diff --exit-code`.
2. Full test suite incl. PostgreSQL integration: Phase 9 final gate was **1,557 passing, 0 failing, 0 skipped** (1,032 top-level, 525 integration).
3. These guards must still pass **unmodified in intent**: `public-ai-routes`, `api-auth-status-phase9`, `http-status-phase9`, `csp-phase9`, `schema-catalog-alignment-phase9`, `migration-immutability-phase9`, `a11y-responsive-phase9`, `admin-guard`.
4. Production build, then `scripts/phase9-qa/sweep.mjs` (CSP/console), `authprobe.mjs` (admin RSC isolation incl. any AI admin pages), `responsive-a11y.mjs` on the new `/assistant` page in en + ar, 320-1440 px.
5. CSP: the assistant UI must not introduce inline styles, `eval`, or new hosts without an explicit, narrow, justified directive; re-read `docs/phase9-security-review.md` §4.
6. Dependency audit again after merging Track B's dependencies (`docs/phase9-dependency-audit.md`).
7. Confirm Track A's rate limits are unaffected and Track B's limiter works independently when both run in the same process.
