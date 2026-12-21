# CHECKPOINT — TASK-003: Cart Lifecycle & Catalog Freshness Hardening

> **Note:** the logout behavior described in this document (retirement after sign-out, best-effort) is superseded by `CHECKPOINT_TASK_003_FINAL.md` (fail-closed logout, retirement before sign-out). All other content still applies.

**Final status: COMPLETED WITH LIMITATIONS** (see sections 10, 11 and 14).

> **Revision 2 (post-review fix).** The first TASK-003 delivery rotated the browser's guest cookie after a failed final merge but left the abandoned guest row keyed by the old `guest_<uuid>`, so a copied old identifier still reached it. That was reported as a risk and rejected as a blocking security issue. It is fixed in this revision — see **section 0**. All numbers below are from the fixed tree.

## 0. Post-review fix: retire the old guest identifier (blocking issue)

**Problem (reproduced first).** The new regression test was written before the fix and run against the unfixed code: it failed at "no cart row is keyed by OLD_ID any more" — the abandoned row was still addressable by the old id.

**Fix (Option B, no migration).** After a *successful* sign-out, `retireGuestCartIdentity(abandonedGuestSessionCartId)`:
1. gives the browser a fresh `guest_<uuid>` and drops the leaving user's merge notices (as before);
2. re-keys the abandoned guest row — `UPDATE Cart SET sessionCartId = 'retired_<random uuid>' WHERE sessionCartId = <old id> AND userId IS NULL`.

The retired key (a) is not a valid guest identifier, so it can never pass `isValidSessionCartId` or be presented as a cookie; (b) is never issued to any browser; (c) is unrelated to the browser's new id (the two are generated independently and structurally different prefixes). The row keeps its items and `version` (no version churn; items are not rewritten, so the `Cart.version` guards are unaffected) and is never attached to a user. The old identifier now addresses no cart.

The old identifier is captured by the new internal helper `readGuestSessionCartId()` **before** the merge (a successful merge deletes the cookie), validated by shape, and passed explicitly. If no row matches (merged, consumed, empty, never persisted, or the id belonged to an account-owned row) the update matches nothing.

**Failure handling.** The re-key is best-effort: if it fails, logout still succeeds, the browser is still rotated, and `auth.sign_out_guest_retire_failed` is reported. Residual risk in that double-failure case is in section 14.

**Files touched by the fix:** `lib/cart-merge.ts` (`readGuestSessionCartId`, extended `retireGuestCartIdentity`), `lib/actions/auth.actions.ts` (capture + pass the old id), `tests/integration/cart-lifecycle-db.test.ts`, `scripts/cart-e2e-check.mjs`. No other source changed; no schema/migration; no new dependency.

**Tests added/updated for the fix:**
- New **Case 4b**, covering the 10 requested points in order: guest cart with `OLD_ID` → forced final-merge failure → successful logout → `OLD_ID` saved before logout → access attempts with `OLD_ID` (read, `updateCartItem`, `clearCart`, direct `mergeGuestCartIntoAccount`, and signing in with it) → old id addresses no row (DB and actions) → browser has a different fresh guest id that is also not the retired key → the fresh anonymous cart does not contain the abandoned items and is a different row → account cart id/version/contents unchanged → a different user on the same browser (and another user presenting `OLD_ID`) inherits nothing. Also asserts the abandoned row is `userId IS NULL`, contents and version unchanged, keyed `retired_<uuid>`, not matching the guest pattern; and no stock/ledger change.
- New test: if the re-key itself fails, logout still succeeds, the browser is still rotated, the failure is reported, the account cart is intact.
- Cases 2 and 4 now find the abandoned row by primary key and assert the old id addresses nothing (they previously looked it up by the old id — the vulnerable behavior).
- Case 5 additionally asserts account-owned rows (including one keyed like a guest id that a forged cookie presents at logout) are never re-keyed.
- Real-stack **T3-B** now asserts the old id addresses nothing, the row is `retired_…` and not the browser's new id, a replay of the copied cookie cannot read/modify it, and signing in with it attaches nothing.
- **Kept:** Case 3 (final merge succeeds during logout) and Case 3b, unchanged.

## 1. Task goal

- **A.** Refresh stale cart display metadata (`name`, `slug`, `image`, `sku`, `variantName`, `price`) from the database during authoritative cart reconciliation, without touching checkout security.
- **B.** Harden logout isolation: a guest cart cookie that TASK-002 deliberately keeps after a failed sign-in merge must never become the next person's cart on the same browser.
- Constraints: focused change, no schema/migration, no new dependencies, TASK-001 ledger and TASK-002 guarantees preserved.

## 2. Starting checkpoint

- Input: `Nexora_TASK-002_CHECKPOINT.zip` (extracted into a clean directory; no older archive used).
- Source was inspected before editing. The TASK-002 report matched the source in every respect I checked (merge module, action surface, `userId IS NULL` guards, `Cart.version` guards).
- A local-only git repository (commit `f63661a`, "TASK-002 baseline") was created to get exact diffs. It is **not** in the delivered ZIP.
- **Baseline established before any edit** (PostgreSQL 16.15, all 15 migrations applied, Node v22.22.2):
  - `npm run typecheck`: clean.
  - `npm test` (DB enabled): **189 tests, 187 pass, 2 fail** — `checkout-integrity-db` (`server-only` import) and `seed-admin` (needs `SEED_PASSWORD`). Both are the documented pre-existing failures.
  - `npx eslint`: **1 error** (`components/ui/image.tsx:95`, `react-hooks/set-state-in-effect`), pre-existing.
  - Cart suites (`cart-merge-utils`, `cart-utils`, `cart-totals`, `cart-persistence-db`): 51/51.

## 3. Files changed (7 tracked files; +281 / −31)

| File | Change |
|---|---|
| `lib/cart-core.ts` | `recalculateCart` now also selects the product's `name`, `slug` and first image (`orderBy position asc, take 1`, the semantics used everywhere else) and rewrites `name`, `slug`, `image`, `sku`, `variantName`, `price` on every line from the database. Text is trimmed like the cart item schema trims it on parse (prevents write churn). Customer messages use the refreshed name. |
| `lib/constants/cart.ts` | `CART_PLACEHOLDER_IMAGE = "/images/placeholder.jpg"` — the value `addItemToCart` already used, now shared (no new image policy). |
| `lib/actions/cart.actions.ts` | `buildCartItem` uses the shared placeholder constant. `getSessionCartId` delegates cookie issuing to `issueGuestCartCookie()` (single definition of the cookie's attributes). Removed the now-unused private `generateSessionCartId`. No other behavior change; exported action surface unchanged (7 actions). |
| `lib/cart-merge.ts` | Added `issueGuestCartCookie()`, `readGuestSessionCartId()` and `retireGuestCartIdentity(abandonedId)` (internal, `server-only`, not a `"use server"` module). The last one rotates the browser identity **and** re-keys the abandoned guest row to an unreachable `retired_<uuid>`. |
| `lib/actions/auth.actions.ts` | `signOutAction`: reads the trusted user id from `auth()` before sign-out, remembers the browser's guest id, performs a best-effort final merge, signs out, and **only after a successful sign-out** retires the guest identity (browser cookie + abandoned row). |
| `tests/cart-utils.test.ts` | +6 unit tests (change detection sees display-only changes). |
| `scripts/cart-e2e-check.mjs` | +4 real-stack checks (T3-A..D, T3-B includes replay of the copied old cookie); `Jar` records the last response's `Set-Cookie` headers. |

## 4. Files added

- `tests/integration/cart-lifecycle-db.test.ts` — 20 real-PostgreSQL integration tests.
- `CHECKPOINT_TASK_003.md` — this file.

## 5. Files removed

None.

## 6. Exact behavior changes

**A. Metadata freshness.** Every reconciliation (cart read, add/update/remove/coupon, login merge, ownership transfer) rewrites the stored line from the database. If anything differs, the existing version-guarded `persistCartRevision` stores it (one new revision); once fresh, later reads do not write. Image: lowest `position` wins (also when position 0 is absent); no image → `/images/placeholder.jpg`, the value that `addItemToCart` already produced. Unavailable lines (inactive/deleted/archived/out of stock) are still removed with the same messages; stock clamping, price messages and coupon dropping are unchanged (now using the refreshed name).

**B. Logout.**
1. `auth()` supplies the user id (no id is accepted from any client input; `signOutAction` takes no arguments).
2. If a guest cookie exists, `mergeGuestCartFromCookie(userId)` runs (never throws; version-guarded; atomic). A failure is logged as `commerce.cart_merge_failed` (from the merge) and `auth.sign_out_cart_merge_failed` (from logout).
3. `authSignOut` runs. If it fails, nothing else happens and the original error is thrown as before.
4. After a successful sign-out, `retireGuestCartIdentity(oldId)` replaces the cookie with a **fresh** `guest_<uuid>`, drops the `cartNotice` cookie, and re-keys any abandoned guest row (`userId IS NULL`) from the old id to a random `retired_<uuid>`. If issuing the cookie fails, it deletes the cookie instead (the next cart request issues a new one). If the re-key fails it is reported and logout still succeeds.
5. Only done when a signed-in user existed at the start of the request, so a stray anonymous sign-out request cannot orphan a visitor's own guest cart.

A failed final merge leaves the old guest cart as an abandoned, unattached row (`userId IS NULL`, contents and version unchanged) keyed by a retired, unreachable id; the old guest identifier addresses nothing.

## 7. Security decisions

- **Trusted user id only.** From the server-side session (`auth()`); the action has arity 0. A test makes the merge target a bystander account and asserts it is untouched.
- **No remote merge.** No merge/cookie helper was added to a `"use server"` module. A test pins the exact action surface of both modules (`signInAction/signOutAction/signUpAction`; the 7 cart actions).
- **Guest ownership unchanged:** `guest_<uuid>` with `userId IS NULL` only; account carts addressed by `userId`.
- **Logout cannot be blocked or poisoned by the cart:** every cart step is best-effort and logged; sign-out success is decided only by `authSignOut`.
- **Identity is retired only after a successful sign-out** (tested with a failing sign-out).
- **Leaving user's merge notices are dropped** so the next person never sees them (this leak existed before TASK-003 for any unread notice).
- **The abandoned guest row is re-keyed (Option B).** The old `guest_<uuid>` is a bearer identifier; removing it from the browser is not enough if someone copied it. After a successful sign-out the row is re-keyed to `retired_<random uuid>`: not a valid guest id, never issued to a browser, independent of the browser's new id, guarded by `userId IS NULL` so account-owned rows are never touched, and without any change to items or `version`. (This reverses the first revision's decision not to re-key.)
- **No schema change / migration.** Existing model is sufficient.
- Checkout untouched (`lib/commerce/checkout.ts` has an empty diff); a test tampers with the stored snapshot (name/slug/SKU/price/image) and shows checkout still returns database values and still reports the price change.

## 8. Tests run

| Suite | Run as |
|---|---|
| Unit | `tests/cart-merge-utils.test.ts`, `tests/cart-utils.test.ts`, `tests/cart-totals.test.ts` and all other unit tests via `npm test` |
| PostgreSQL integration (real DB) | `tests/integration/cart-lifecycle-db.test.ts` (new), `cart-persistence-db.test.ts`, and the other integration files |
| Real stack | `next build` → `next start -p 3100` → `scripts/cart-e2e-check.mjs` (real Auth.js, real `Set-Cookie`) |
| Regression | TASK-001 `inventory-ledger-db.test.ts`, `commerce-db`, `notifications-db`, `support-db`; `phase3/5b/5c` scripts |
| Static | `npm run typecheck`, `npx eslint` (project-wide and changed files), `npm run build` |
| Mutation / negative | 12 targeted source mutations; the new real-stack script run against the TASK-002 build |

Test environment note: the integration tests simulate the browser and stub `@/auth`/`next/headers` (same method as TASK-002); failures are injected with real PostgreSQL triggers and locks, not mocks.

## 9. Test results (exact)

| Suite | Result | Notes |
|---|---:|---|
| New `cart-lifecycle-db.test.ts` | **20 / 20** | A: 8 tests (metadata, image semantics, no churn, merge/transfer, rules, coupons, checkout independence, version-guard race). B: 12 tests (Cases 1, 2, 3, 3b, 4, **4b**, retire-failure, 5, failed sign-out, anonymous sign-out, trusted id, action surface) |
| New unit tests (`cart-utils.test.ts`) | **11 / 11** | 6 added; file total 11 |
| `cart-persistence-db.test.ts` (TASK-002) | **28 / 28** | unchanged, still green |
| Cart unit set (`cart-merge-utils`, `cart-utils`, `cart-totals`) | all pass | included in the full runs below |
| `npm test`, DB enabled | **215 tests, 213 pass, 2 fail, 0 skipped** | baseline 189/187/2; +26 = 20 integration + 6 unit; the 2 failures are the pre-existing ones |
| `npm test`, no DB env | **153 tests, 147 pass, 1 fail, 5 skipped** | only failure: `seed-admin` (pre-existing) |
| Real stack `cart-e2e-check.mjs` | **15 / 15** | 11 TASK-002 checks + 4 new (T3-A..D), on a clean production build of the fixed tree |
| Negative control A: same script vs TASK-002 build | **11 / 15** | the 4 new checks fail on the old code (measured in revision 1) |
| Negative control B: same script vs fixed tree with the re-key removed (cookie rotation only = revision-1 behavior) | **14 / 15** | exactly **T3-B** fails (production build of a mutated copy) |
| `npm run typecheck` | exit 0 | clean |
| `npx eslint` (project-wide) | **exit 1, 1 error** | `components/ui/image.tsx:95` — pre-existing, identical on baseline. **Project-wide lint is NOT clean.** |
| `eslint` on all 8 changed/new files | exit 0 | clean |
| TASK-002 `cart-persistence-db` | **28 / 28** | re-run after the fix |
| `npm run build` | exit 0 | Next.js 16.3.2 (Turbopack). `.next` deleted first: clean build, compiled in 51 s, on the final fixed tree |
| Mutation checks | **17 / 17 caught** | 12 original (all re-run on the fixed code) + 5 new old-identifier mutations; see below |

**Mutation checks actually performed (M1–M12; N1–N5 below)** (each applied to the real source, both DB suites run, file restored afterwards; restoration verified by `diff`):

| # | Mutation | Caught by |
|---|---|---|
| M1 | metadata refresh disabled | 7 tests |
| M2 | image fallback keeps stale image | image-semantics test |
| M3 | guest-cookie rotation removed | 5 tests |
| M4 | final logout merge removed | 6 tests |
| M5 | identity retired even if sign-out fails | failed-sign-out test |
| M6 | rotation for anonymous callers too | anonymous-sign-out test |
| M7 | leaving user's notices not dropped | Case 3 |
| M8 | `userId IS NULL` removed from merge lookup | Case 5 — **initially escaped** (the update has a second `userId: null` guard, so ownership never changed); fixed by asserting that forged cookies are "nothing to merge", not a failed merge attempt, then re-run: caught |
| M9 | account cart deleted at logout | 7 tests |
| M10 | `Cart.version` guard removed | new race test + 2 TASK-002 tests |
| M11 | failed final merge blocks logout | 3 tests |
| M12 | logout merges into the wrong account | 4 tests (first version of this mutation was a no-op expression and was discarded; the reported one is the rebuilt version) |

**Old-guest-identifier mutations added with the fix** (same procedure; all re-run on the fixed code and caught):

| # | Mutation | Caught by |
|---|---|---|
| N1 | abandoned-row re-key removed (browser cookie rotated only = the rejected behavior) | Case 2, Case 4, Case 4b |
| N2 | abandoned row re-keyed to the browser's NEW guest id | Case 2, Case 4, Case 4b |
| N3 | re-key drops the `userId IS NULL` guard | Case 5 (account-owned row re-keyed) |
| N4 | old id not captured before the merge | Case 2, Case 4, Case 4b + 1 more |
| N5 | re-key failure escapes and breaks logout | retire-failure test |

**TASK-001 / legacy scripts:** ledger 14/14; `commerce-db`, `notifications-db`, `support-db` pass (17 incl. ledger across the 4 files); `phase3` 6/6, `phase5b` 8/8, `phase5c` 7/7.

## 10. Known failures (all pre-existing, none caused by TASK-003)

1. `tests/integration/checkout-integrity-db.test.ts` — imports `server-only` outside Next ("cannot be imported from a Client Component module"). Fails identically on the baseline.
2. `tests/seed-admin.test.ts` — requires `SEED_PASSWORD`. Fails identically on the baseline.
3. `components/ui/image.tsx:95` ESLint `react-hooks/set-state-in-effect`. Identical on the baseline.

Not fixed on purpose (out of scope).

## 11. Environment limitations

- PostgreSQL 16.15 was installed for this session (throwaway database); the service stopped once between tool calls and was restarted — one test run failed with "can't reach database" and was simply re-run.
- `prisma generate` can only run with the schema-engine download bypassed (`PRISMA_SCHEMA_ENGINE_BINARY=/bin/true`, `PRISMA_ENGINES_CHECKSUM_IGNORE_MISSING=1`); migrations were applied with `psql`. No migration exists in this task. The generated client is gitignored and not in the archive.
- No real browser: the real-stack script replays Server Actions over HTTP with a cookie jar; client JavaScript (`useActionState`, toasts, redirects, the header form) is not executed.
- HTTPS termination (`x-forwarded-proto`) was not exercised; the `Secure` attribute depends on `NODE_ENV=production` and was not asserted on the wire (the other attributes were).
- Build env used placeholder `AUTH_SECRET`, `NEXT_PUBLIC_APP_URL=https://example.com`, throwaway DB.
- A first negative-control build failed because Turbopack rejects a symlinked `node_modules`; rebuilt with a hard-linked copy. Environment artifact only.

## 12. TASK-001 regression status

**Intact.** No protected file changed (`git diff` empty for `lib/admin/inventory.ts`, `lib/actions/order.actions.ts`, `lib/actions/admin.actions.ts`, `prisma/**`, `tests/integration/inventory-ledger-db.test.ts`, `lib/commerce/checkout.ts`, both older checkpoint documents). Ledger suite 14/14; legacy phase scripts 6/6, 8/8, 7/7. The new tests assert that reconciliation, logout and merge leave variant stock unchanged and write zero `InventoryTransaction` rows.

## 13. TASK-002 regression status

**Intact.** `cart-persistence-db.test.ts` 28/28; cart unit tests pass; the 11 original real-stack checks pass on the production build. Verified specifically: no remotely callable merge (action surface pinned in a test and in the production manifest check), `userId IS NULL` guest lookups, cookie shape validation, account carts addressed by `userId`, `Cart.version` guards (a new test also covers the refreshed-line persistence path), atomic merge, reads that do not write when nothing changed.

## 14. Remaining risks / limitations

1. **Double failure.** If the final merge fails *and* the re-key `UPDATE` also fails (for example the database is unavailable for both), the abandoned row stays keyed by the old id until cleaned up; the browser is still rotated and `auth.sign_out_guest_retire_failed` is reported. This is tested (the failure is reported, logout succeeds, the browser rotates) but the row's old key is, by definition, still valid in that case. Closing it needs a scheduled cleanup of stale guest rows.
2. **No garbage collection** of abandoned guest rows (unchanged from TASK-002); retired rows (`retired_<uuid>`) accumulate when a logout merge fails and are unreachable but not deleted.
3. **In-flight requests:** a request from another tab sent before logout with the old cookie while the session was valid is handled as a signed-in request (merge retry into that account) — harmless, but not separately tested.
4. **A signed-in browser whose session expired by itself** (no logout) keeps its guest cookie; that is the pre-existing "shared browser merges into the next sign-in" behavior, not a logout case.
5. **Refreshed names are not used in "unavailable" messages**, because for a removed line the stored name is the only one available/consistent (unchanged behavior).
6. **`/images/placeholder.jpg` does not exist in `public/`** (found while preserving the placeholder behavior). It has been the cart's placeholder value since before TASK-003; `ImageWithFallback` defaults to a different path (`/placeholder.png`). Outside scope; recorded only.
7. Checkout's own image fallback (`?? item.image`) was left as is; checkout stays independent of this change.
8. Pre-existing: sign-up ignores `callbackUrl`; in-memory per-process login rate limiter; merge notices live in a 1-hour cookie.

## 15. Final status

**COMPLETED WITH LIMITATIONS.** Objectives A and B are implemented with a small diff (7 modified files, 1 new test file, no schema change, no new dependencies), proven by 20 new integration tests, 6 new unit tests, 4 new real-stack checks (15/15 on a clean production build; 11/15 on the old code; 14/15 with the old-identifier re-key mutated out), and 17/17 mutation checks. After a failed final merge at logout the old guest identifier is demonstrably unusable (database level, server actions, real stack). TASK-001 and TASK-002 behavior is intact. The limitations are those in sections 10, 11 and 14, chiefly the pre-existing project-wide lint error and the absence of a real browser.
