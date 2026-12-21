# CHECKPOINT — TASK-002: Cart Persistence & Login Merge

**Final status: COMPLETED WITH LIMITATIONS** (see section 15).

## 1. Task objective

Make guest cart persistence and the guest → account merge reliable, secure, concurrency-safe and
predictable, without rebuilding the cart system, adding dependencies, changing the schema, or touching
checkout/inventory (TASK-001) behaviour.

## 2. Input checkpoint identification

- Input: `Nexora_TASK-001_CHECKPOINT.zip`, md5 `f8481364c4b83acea49a9a599a6e30c2`, byte-identical to the archive produced at the end of TASK-001.
- Contents verified before any edit: `SALE` enum + migration `20261024090000_inventory_reason_sale`, `deductVariantStock`/`restoreVariantStock`, `tests/integration/inventory-ledger-db.test.ts`, `CHECKPOINT_TASK_001.md`.
- The archive has no `.git` and no GitHub repository was reachable from this session, so there was nothing to reconcile. A local-only git repository was created from the archive (commit `759732e`, "TASK-001 baseline") to produce exact diffs. It is **not** part of the delivered ZIP and nothing was pushed.

## 3. Initial cart / auth findings (all verified against code *and* the running app)

| # | Finding | Evidence |
|---|---|---|
| 1 | **The login/sign-up merge never ran.** `signInAction`/`signUpAction` called `auth()` right after `authSignIn(..., redirect:false)`. Auth.js puts the session cookie on the *response*; `auth()` reads the *request*, so it returned `null` and the `if (session?.user?.id)` guard silently skipped the merge. | Instrumented dev run logged `auth() right after authSignIn -> null` while the session cookie was issued. Real-stack script on the baseline build: transfer, merge, stock, sign-up and concurrent-login checks all failed ("merge did not run"). |
| 2 | **`mergeGuestCartIntoUserCart(userId)` was exported from a `"use server"` file** and trusted its argument: by construction a caller could push their guest items into any account's cart. | In this production build it was **not registered** in `server-reference-manifest.json` (Next prunes actions no client code references), so it was not remotely callable *here*; that is obscurity, not authorization, and any future client import would have exposed it. |
| 3 | Guest lookups matched on `sessionCartId` alone: no `userId IS NULL` requirement and no validation of the (client-controlled) cookie value. | Baseline build: presenting an account cart's internal `user_<uuid>` as the guest cookie **returned that account's cart items**. Exploiting it needs that unguessable id, but the guard was missing. |
| 4 | **`getCart` wrote to the database on every read** and bumped `version`: Prisma `Decimal.toString()` yields `"275"`/`"275.5"` while the calculator emits `"275.00"`/`"275.50"`, so "did anything change?" was always true. | Baseline build: 3 plain reads moved `version` 1 → 4. Causes spurious cross-tab conflicts. |
| 5 | Merge-time clamps/removals/coupon drops were computed and thrown away (no customer explanation); the transfer branch skipped revalidation, ignored the unique(`userId`) race and dropped the guest coupon. | Code reading + integration tests. |
| 6 | `mergeCartItems` lost quantity when the *account* cart listed a variant twice. A failed persist in `getCart` was ignored. | Unit test / code reading. |
| 7 | Guest persistence itself was sound: stable cookie, `Secure; HttpOnly; SameSite=lax; Path=/; Max-Age=2592000` (30 d), PostgreSQL-owned cart. | Verified on the wire from the production server. |

(An early suspicion that guests never receive their cookie was a bug in my test harness, which posted `addItemToCart` to the wrong page; ruled out and not a product defect.)

## 4. Confirmed root causes

Findings 1–4 above. Finding 1 is the headline defect; 2–3 are authorization hardening; 4 is a correctness/concurrency defect.

## 5. Files changed

Protected TASK-001 files: **no changes** (`git diff` against the baseline commit is empty for `lib/admin/inventory.ts`, `lib/actions/order.actions.ts`, `lib/actions/admin.actions.ts`, `prisma/**`, `tests/integration/inventory-ledger-db.test.ts`, `CHECKPOINT_TASK_001.md`). No schema or migration changes.

| File | Change |
|---|---|
| `lib/cart-merge.ts` (new, 190 lines) | Internal, `server-only`, **not** a Server Action module. `mergeGuestCartIntoAccount(userId, guestSessionCartId)` (cookie-free DB core, never throws) and `mergeGuestCartFromCookie(userId)` (cookie wrapper). |
| `lib/cart-core.ts` (new, 90 lines) | `recalculateCart` and `persistCartRevision` **moved verbatim** out of `cart.actions.ts` (a `"use server"` file can only export public actions), plus the shared `CartTotals` type. |
| `lib/actions/cart.actions.ts` | Removed the public merge export; guest lookups require `userId IS NULL` (`AND: { userId: null }`); cookie shape validated; `getCartOwner` retries a pending merge for signed-in users; `getCart`: Decimal-safe change detection, one read-only re-read on a lost race, consumes merge notices. Now exports only the 7 intended actions. |
| `lib/actions/auth.actions.ts` | Sign-up merges using the id of the row it just created; sign-in uses the email whose password was verified in the same request, normalized exactly like `authorize()`. A merge problem is logged and swallowed so a successful login is never reported as failed. Removed the `auth()` dependency. |
| `lib/cart-utils.ts` | `mergeCartItems` sums duplicates on both sides; added `parseStoredCartItems` (per-item lenient), `isValidSessionCartId`, `encodeCartNotices`/`decodeCartNotices`. `parseCartItems` (used by checkout) is **unchanged**. |
| `lib/constants/cart.ts` | Cookie names and the guest-id pattern. |
| `tests/cart-merge-utils.test.ts` (new) | 14 unit tests. |
| `tests/integration/cart-persistence-db.test.ts` (new) | 28 real-database integration tests. |
| `scripts/cart-e2e-check.mjs` (new) | 11 real-stack checks against a running server (not part of `npm test`). |
| `CHECKPOINT_TASK_002.md` (new) | This file. |

Tracked-file diff vs the TASK-001 baseline: 4 files, +203 / −255 (mostly code moved into `cart-core.ts`).

## 6. Security / authorization decisions

- **No remotely callable merge exists.** The merge lives in a non-`"use server"` module, so it cannot become a Server Action even if later imported by client code. `userId` is accepted only from server code that established it itself: the new row at sign-up, or the account whose password was verified in the same request (never request input, never a client id). A test asserts no `merge*` name is exported from either action module; the real-stack script asserts none is in the production manifest.
- **A guest identifier can only ever address a guest cart.** Lookups require `userId IS NULL`; the cookie must match `guest_<uuid>` or it is discarded and replaced; ownership transfer rotates the row's `sessionCartId` to an unissued `user_<uuid>`. Tested with forged/garbage/well-formed-but-unknown ids and with a guest-shaped id deliberately attached to an account-owned row.
- **Logout leaks nothing:** account carts are keyed by `userId`; a signed-out browser gets a fresh guest identity. Nothing global is cleared; every account cart stays in PostgreSQL.
- Anonymous callers cannot merge into an arbitrary account: there is no public entry point. Via the internal API an unknown account id fails at the database foreign key and leaves the guest cart intact (tested).
- Prices, totals, stock and availability always come from the database (`addItemToCart` accepts ids and a quantity; extra fields such as `price` are ignored, tested).

## 7. Guest persistence behaviour

Unchanged design, now hardened: `sessionCartId` cookie (`Secure` in production, `HttpOnly`, `SameSite=lax`, `Path=/`, 30 days from issue, not sliding). The cart lives only in PostgreSQL; no localStorage. Refreshes reuse the same cookie and cart and no longer write or bump `version`. Cart operations never reserve stock or write the inventory ledger (asserted). Empty carts behave consistently (empty guest cart rows are retired at sign-in).

## 8. Login / sign-up merge behaviour

Eager merge at sign-in/sign-up (so checkout, which reads the cart by `userId`, sees it immediately), plus an idempotent retry on the next cart request of a signed-in browser that still carries a guest cookie.

| Case | Behaviour |
|---|---|
| Guest cart, account has no cart | The same row is re-keyed to the account in one version-guarded UPDATE (with authoritative stock/price/coupon data re-applied). Old guest id/cookie retired. |
| Both carts | Items combined by variant (A2,B1 + A3,C2 → A5,B1,C2), re-priced and re-validated from the database; account cart updated and guest cart consumed in **one transaction**. Account coupon wins; a guest-only coupon is adopted and re-validated. |
| No / empty / stale guest cart | Login works; the account cart is untouched; an empty guest row and the stale cookie are retired. |
| Repeated or simultaneous merge | Applied exactly once (guest cart is consumed; every write is version-guarded). |
| Quantity reduced / item unavailable / price changed / coupon dropped | Customer-facing messages travel in a 1-hour `httpOnly` cookie and are shown once as the existing "Your cart was refreshed" toast on the next cart view. |
| **Merge failure** | Both carts unchanged, guest cookie kept, **login still succeeds**, retried on the next cart request. After 2 attempts (one re-read) it gives up safely: no retry loop. |

## 9. Concurrency and transaction guarantees

- `Cart.version` optimistic concurrency is preserved and now also guards the merge: account update (`version`), guest consumption (`version` + `userId IS NULL`) in one `$transaction`; either both commit or both roll back.
- Deterministic mid-merge tests hold a real `ACCESS EXCLUSIVE` lock on `ProductVariant` so the merge blocks after reading both carts, change a cart in that window, then release: a concurrent **account** change is never overwritten, a concurrent **guest** change is neither lost nor double counted, and endless conflicts end in a safe `failed` state.
- Transfer vs concurrent account-cart creation: `unique(userId)` arbitrates; the loser falls through to the merge path (two guest carts racing to become one account's first cart both survive, 3 rounds).
- Read-time reconciliation never persists a stale snapshot over a newer one (version-guarded; on a lost race it re-reads once, read-only). Tested with a concurrent read + add.

## 10. Tests actually run

Environment: local PostgreSQL 16 (throwaway), all 15 migrations applied with `psql`; Node 22; Prisma client generated with the engine-download check bypassed (generation only).

| Suite | How | Scope |
|---|---|---|
| `tests/cart-merge-utils.test.ts` | `tsx --test`, no DB | Pure unit tests |
| `tests/integration/cart-persistence-db.test.ts` | real PostgreSQL; real cart/auth actions and merge; **simulated** browser + **stubbed** `@/auth` (it mirrors the observed `auth()`-is-null-at-sign-in behaviour) | Brief's cases A–O |
| `scripts/cart-e2e-check.mjs` | **real** `next start` production server, real Auth.js, real cookies, over HTTP | 11 end-to-end checks |
| Existing suites | `npm test` in two configurations; TASK-001 tests and scripts run separately | Regression |

## 11. Tests passed

- Unit: **14/14**. Integration: **28/28**. Real-stack script: **11/11**.
- `npm test`, DB enabled: **190 tests, 189 pass**. `npm test`, default (no env): **147 tests, 141 pass, 5 skipped**.
- `npm run typecheck`: clean. `npm run build`: **succeeded** (Next.js 16.3.2, Turbopack; env: placeholder `AUTH_SECRET`, `NEXT_PUBLIC_APP_URL=https://example.com`, throwaway DB).
- eslint on all changed/new files: clean.

**Do the tests prove anything? Controls performed:**
- *Mutation check:* 9 targeted breakages of the implementation (sign-in merge disabled; `userId IS NULL` filter removed; cookie validation removed; Decimal compare reverted; guest-consumption check removed; account version guard removed; duplicate-summing broken; revalidation skipped; sign-up id wrong): **9/9 caught.** Two (guest-consumption check, account version guard) initially escaped, which exposed that no test created a change *mid-merge*; the deterministic J2 tests were added and now catch both.
- *Real-stack negative control:* the identical script against a build of the original TASK-001 baseline: **2/11 pass** (9 fail), versus 11/11 on the new code.

## 12. Tests failed

None attributable to TASK-002. The only failures anywhere are the documented baseline ones (below).

## 13. Tests blocked by the environment / not run

- Prisma CLI migration commands are blocked (schema engine download), but TASK-002 has **no schema or migration change**, so nothing needed them.
- No real browser (no headless browser available). The real-stack script replays Server Actions over HTTP with a cookie jar; it does not execute client JavaScript (`useActionState`, toasts, redirects after login).
- HTTPS termination (`x-forwarded-proto`) was not exercised in the final script run; the `Secure` cookie attribute was verified on the wire only.
- Pre-existing baseline issues (unchanged, not fixed): `checkout-integrity-db.test.ts` `server-only` import failure; `seed-admin.test.ts` needs `SEED_PASSWORD`; ESLint error in `components/ui/image.tsx` (identical on the original code).

## 14. TASK-001 regression status

Intact. Ledger integration tests **14/14**; original `commerce-db`, `notifications-db`, `support-db` pass; `phase3`/`phase5b`/`phase5c` scripts **6/6, 8/8, 7/7**; the only DB-enabled `npm test` failure is the same pre-existing `server-only` import error documented in `CHECKPOINT_TASK_001.md`. No protected file was modified; no `InventoryTransaction` or stock change is produced by any cart operation (asserted in tests).

## 15. Remaining risks / limitations

1. **Cart display snapshots are not refreshed.** Price, stock, availability and coupons are re-read from the database, but a stored line's name/image/slug keep the values from when it was added. Checkout uses database data, so money is unaffected.
2. **No guest-cart garbage collection.** Abandoned guest rows accumulate; the 30-day cookie is not sliding.
3. **Merge notices are best-effort.** They live in a 1-hour cookie, are shown on the next cart view, and are lost if the cart is not opened in time. Checkout still independently rejects/reports stale data.
4. **Shared browser:** by design a guest cart in the browser merges into whoever signs in there next.
5. A persistently failing merge is retried (at most 2 attempts) on every cart request of that signed-in browser until it succeeds; it never blocks the cart.
6. Sign-up still ignores `callbackUrl` and redirects to `/` (pre-existing, untouched). The login rate limiter is in-memory and per-process (pre-existing); it is why the real-stack script gives each simulated browser its own client address.
7. Removing the public `mergeGuestCartIntoUserCart` export would break any external caller; none exists in the repository.
8. Behaviour was verified on a production build; `next dev` was used only for diagnosis.

## 16. Final task status

**COMPLETED WITH LIMITATIONS.** The login merge now actually runs under the real Auth.js/Next.js stack, cart ownership is enforced server-side with no remotely callable merge, merges are atomic, version-guarded, idempotent and failure-tolerant, stock/price/coupon rules are re-applied with customer-visible explanations, and TASK-001 is untouched and green.
