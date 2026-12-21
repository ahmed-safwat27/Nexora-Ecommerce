# CHECKPOINT — TASK-003 FINAL SECURITY PATCH: Logout Isolation (fail closed)

**Status: COMPLETED WITH LIMITATIONS** (see section 12 — chiefly: the old guest id is retired, not *revoked*).

This is a narrow corrective patch to TASK-003. It supersedes the logout parts of `CHECKPOINT_TASK_003.md`; everything else in that document (metadata freshness, TASK-001/002 status) still stands.

## 1. Baseline

- Source baseline: `Nexora_TASK-003_CHECKPOINT.zip`, md5 `06c3126536971df6a836ef598bbebb85`, extracted fresh into a clean directory (no older archive used).
- That zip was not re-attached to this request (the upload folder held only the TASK-002 archive), so the copy I delivered earlier was used. Its md5 matched in both places it was stored.
- A local git commit of the extracted baseline was used only for exact diffs; `.git` is not in the delivered archive.

## 2. Root cause (three fail-open paths, two reported + one found while tracing)

| # | Where | What happened |
|---|---|---|
| 1 | `signOutAction`: `try { userId = (await auth())?.user?.id ?? null } catch { log }` | An exception from `auth()` left `userId = null`, which is indistinguishable from "anonymous". The retirement logic was guarded by `if (userId)`, so Auth.js sign-out completed and the old guest identity was never retired. |
| 2 | `signOutAction` / `retireGuestCartIdentity` | Retirement ran **after** `authSignOut`, and a database failure while re-keying the abandoned guest row was caught and logged. Logout reported success with the old guest id still valid. |
| 3 | `readGuestSessionCartId` | `catch { return null }` meant an unreadable cookie store looked like "no guest id", silently skipping retirement. Same bug class as #1; fixed the same way. |

Each was reproduced first: the new tests were written before the fix and run against the unfixed code (section 8).

## 3. Behavior after the fix

`signOutAction` now fails closed. The failure result is the project's existing one for this action — a thrown `Error("Unable to sign out right now.")`, no redirect, user left signed in. (The UI wires it as `<form action={signOutAction}>`, which cannot consume a returned failure object, so the existing throw convention was kept rather than changing the UI contract.)

Logout sequence:

1. **Inspect the trusted session.** Three distinct outcomes:
   - session returned → continue;
   - `null` returned → anonymous caller: nothing to isolate; sign-out proceeds; the visitor's own guest cart is left alone;
   - `auth()` throws → **fail**: `auth.sign_out_session_read_failed`, no sign-out.
2. **Capture the browser's guest id before the merge** (a successful merge deletes the cookie). An unreadable cookie store **fails** the action (`auth.sign_out_guest_identity_read_failed`). A missing or malformed cookie is `null`, not an error (it can address no cart).
3. **Best-effort final merge** into the trusted user id, only when the session carries one. Never throws; failure is logged (`commerce.cart_merge_failed`, `auth.sign_out_cart_merge_failed`) and the guest cart is simply abandoned in step 4.
4. **Retire the old guest identity** — `retireAbandonedGuestCart(oldId)` re-keys the abandoned row to a random `retired_<uuid>`, only where `userId IS NULL`. "No row matched" (merge consumed it, never saved, malformed) returns `"none"` and is success. A database failure **fails the action before Auth.js sign-out** (`auth.sign_out_guest_retire_failed`).
5. **Auth.js sign-out.** On failure the user stays signed in (`auth.sign_out_failed`).
6. **Only then** `rotateGuestCartIdentity()` gives the browser a fresh `guest_<uuid>` (independent of the old id and of the retired key) and drops the leaving user's notices, then redirect. This step is hygiene: it never throws and cannot expose anything, because the old id was already retired in step 4.

Retirement now runs for any non-null session, not only when a user id is present (the original `if (userId)` gating was part of the bug); a session without a user id gets its guest identity retired but no merge.

### Partial-failure behavior (documented and tested)

| Failure | Result | State | Retry |
|---|---|---|---|
| `auth()` throws | Fail, no redirect | Nothing changed | Safe; completes once `auth()` works (C1) |
| Guest cookie unreadable | Fail, no redirect | Nothing changed | Safe (C5) |
| Retirement DB error | Fail, no sign-out | Abandoned row unchanged, still keyed by old id; user signed in | Safe; completes, and the merge is retried once (C4) |
| Retirement OK, Auth.js sign-out fails | Fail | User signed in; old id **already dead**; cookie not rotated (it addresses nothing); abandoned cart stays retired | Safe: retry finds merge `none` / retirement `none`, signs out, rotates (C6). The abandoned guest items are **not** recovered on retry (their merge had already failed) |
| Cookie rotation fails after sign-out | Logout succeeds | Old id already retired in the DB, so a leftover cookie addresses nothing | n/a |

## 4. Old-ID replay (including `addItemToCart`) — what is and is not guaranteed

Test D1 (and real-stack T3-B) replay the old id after a failed-merge logout:

- **Read / update / remove / clear / direct merge / sign-in with the old id:** the abandoned cart's contents cannot be read, modified, merged or recovered. The abandoned row stays `userId IS NULL`, keyed `retired_<uuid>`, same items and `version`.
- **`addItemToCart` with the old id: succeeds** and creates a **brand-new cart row** keyed by the old id containing only the newly added item. It is a different row (`id` differs) from the retired cart; the abandoned contents (A×3, C×2) are not recovered. Signing in with that old id merges only this new item, never the abandoned contents.

**The old id is therefore retired from the abandoned cart, but it is not revoked as an identity:** the application still accepts it as a fresh guest identity. I am not claiming complete token invalidation.

Impact assessment: the only data reachable through the old id afterwards is data created under it by whoever presented it; no other user is ever issued that id (the browser is rotated). Still, it is a real limitation.

**Smallest design for full revocation (NOT implemented; requires a migration and your approval):** add one additive table, e.g. `RetiredGuestSession { sessionCartId TEXT PRIMARY KEY, retiredAt TIMESTAMPTZ DEFAULT now() }`; insert the old id in the same transaction as the re-key; make the guest lookup/creation paths (`getSessionCartId`, guest cart find/create, the merge lookup) treat an id present in that table as invalid. Migration impact: one `CREATE TABLE`, no backfill, no change to `Cart`, no table lock on existing data; retention must be indefinite or tied to guest-row cleanup, because server-side acceptance of an id has no expiry. Alternative (larger): HMAC-signed, expiring guest tokens.

## 5. Files changed (4 modified, +443 / −120) and added

Modified:
- `lib/actions/auth.actions.ts` (+58 / −24) — fail-closed `signOutAction`, new sequence, session typed explicitly.
- `lib/cart-merge.ts` (+37 / −33) — `readGuestSessionCartId` now throws on an unreadable store; new `retireAbandonedGuestCart` (throws on DB failure, returns `"retired" | "none"`); `rotateGuestCartIdentity` (cookie part, never throws). The old combined `retireGuestCartIdentity` was removed (its only caller was `signOutAction`).
- `tests/integration/cart-lifecycle-db.test.ts` (+376 net) — see section 7.
- `scripts/cart-e2e-check.mjs` (+35) — T3-B `addItemToCart` replay; new T3-E.
- `CHECKPOINT_TASK_003.md` — one-line "superseded in part" pointer only.

Added: `CHECKPOINT_TASK_003_FINAL.md` (this file).
Removed: none. No schema change, no migration, no dependency change.

Untouched (verified by `git diff` against the baseline): `lib/admin/inventory.ts`, `lib/actions/order.actions.ts`, `lib/actions/admin.actions.ts`, `prisma/**`, `tests/integration/inventory-ledger-db.test.ts`, `lib/commerce/**`, `lib/cart-core.ts`, `lib/actions/cart.actions.ts`, `lib/constants/**`.

## 6. Security properties preserved

Guest lookups still require `userId IS NULL`; account carts are still addressed by `userId`; the user id still comes only from the trusted session (`signOutAction` has arity 0 and no helper is a Server Action — a test pins both exports); the re-key keeps the `userId: null` condition and never touches items or `version`, so `Cart.version` guards are unaffected; no merge Server Action was added; no inventory, ledger or checkout code changed. The guest identifier is never written to logs (asserted on the full log text).

## 7. Tests: added, changed, kept

New (all in `cart-lifecycle-db.test.ts`, real PostgreSQL):

| Test | Covers |
|---|---|
| C1 | `auth()` throws → no sign-out, no retirement, no rotation, session kept; same logout then succeeds once `auth()` works (proves sign-out "would otherwise succeed") |
| C2 | `auth()` returns `null` → anonymous: sign-out proceeds, guest cart untouched |
| C3 | session without user id → no merge, but the guest identity is still retired |
| C4 | retirement DB failure → fail closed (sign-out never reached, session/cookie/abandoned row unchanged, account cart intact, guest id absent from the log); retry then succeeds and merges exactly once |
| C5 | guest cookie unreadable → fail closed |
| C6 | retirement succeeds, Auth.js sign-out fails → still signed in, old id dead, safe retry, account cart unchanged |
| C7 | `retireAbandonedGuestCart` contract: `none` for null/malformed/no-row, account-owned rows (even guest-shaped keys) untouched, DB failure rejects, idempotent |
| D1 | old-id replay via read/update/remove/clear/`addItemToCart`/sign-in/direct merge (section 4) |

Changed — **two of my own earlier tests encoded the contract this patch deliberately reverses**, so they could not be kept as written. They were rewritten (not deleted, skipped or loosened) to assert the stricter contract:
1. "if retiring the abandoned row itself fails, logout still succeeds…" asserted best-effort retirement; replaced by C4, which asserts the opposite (fail closed).
2. "a failed sign-out does not retire or rotate the guest identity" asserted retirement happens after sign-out and that the guest cart stays retryable by the old id. Rewritten: retirement now happens before sign-out, the abandoned cart is already retired, the cookie is not rotated, the user stays signed in; variant 2 (merge succeeds, sign-out fails) is unchanged.
3. The action-surface test now checks the renamed helpers (`retireAbandonedGuestCart`, `rotateGuestCartIdentity`, `readGuestSessionCartId`, `issueGuestCartCookie`) are functions and are not Server Actions.

Kept unchanged and passing: Cases 1, 2, 3, 3b, 4, 4b, 5, anonymous sign-out, trusted-user-id, and all of section A (metadata freshness, concurrency).

## 8. Tests actually executed and results

Environment: PostgreSQL 16 (throwaway database), Node v22.22.2, Next.js 16.3.2.

| # | Command | Result |
|---|---|---|
| 1 | New tests vs the **unfixed baseline** (`npx tsx --test tests/integration/cart-lifecycle-db.test.ts`) | 27 tests, 19 pass, **8 fail**: C1, C3, C4, C5, C6, C7 and the rewritten failed-sign-out test. C1 failed with "failure result, not a success" (logout succeeded although `auth()` threw); C4 failed because no "Unable to sign out" error was raised although retirement had failed. C2 and D1 passed on the baseline (they guard behavior that was already correct) |
| 2 | Same command, fixed tree | **27/27 pass** |
| 3 | `npx tsx --test tests/integration/cart-persistence-db.test.ts` (TASK-002) | **28/28** |
| 4 | `npx tsx --test tests/integration/inventory-ledger-db.test.ts` (TASK-001) | **14/14** |
| 5 | `npx tsx --test tests/cart-merge-utils.test.ts tests/cart-totals.test.ts tests/cart-utils.test.ts` | **29/29** |
| 6 | `npm test`, DB enabled | **222 tests, 220 pass, 2 fail, 0 skipped** (was 215 before the patch: +7 net) |
| 7 | `npm test`, no DB env | 153 tests, 147 pass, 1 fail, 5 skipped |
| 8 | `node scripts/phase3-concurrency-check.mjs` / `phase5b-admin-integration-check.mjs` / `phase5c-resilience-check.mjs` | 6/6, 8/8, 7/7 |
| 9 | `npm run build` (after deleting `.next`) | exit 0, compiled in 38.3 s |
| 10 | `next start` + `node scripts/cart-e2e-check.mjs` (real Auth.js, production build of the fixed tree) | **16/16** (11 TASK-002 + T3-A..E) |
| 11 | Same script vs the **unfixed baseline** production build | 15/16 — exactly **T3-E** fails |
| 12 | `npm run typecheck` | exit 0 |
| 13 | `npx eslint` (project-wide) | exit 1, 1 error: `components/ui/image.tsx:95` (`react-hooks/set-state-in-effect`) — pre-existing, not touched; **project lint is not clean** |
| 14 | `npx eslint lib/cart-merge.ts lib/actions/auth.actions.ts tests/integration/cart-lifecycle-db.test.ts scripts/cart-e2e-check.mjs` | exit 0 (changed files clean) |

### Mutation / negative controls (17 run, 17 caught; implementation restored and verified by `diff` after each)

| # | Mutation | Caught by |
|---|---|---|
| P1 | `auth()` exception treated as anonymous (reported bug #1) | C1 |
| P2 | retirement DB failure swallowed, sign-out continues (reported bug #2) | C4 |
| P3 | retirement step removed | 8 tests (Cases 2, 4, 4b, failed-sign-out, …) |
| P4 | unreadable guest cookie treated as "no guest id" | C5 |
| P5 | retirement gated on `userId` instead of session | C3 |
| P6 | re-key without `userId IS NULL` | Case 5, C7 |
| P7 | re-key keeps the old id | 8 tests |
| P8 | browser rotation removed | 9 tests |
| P9 | "no cart to retire" treated as an error | 7 tests |
| P10 | helper swallows DB failure as `"none"` | C4, C7 |
| P11 | rotation for anonymous callers | C2, anonymous test |
| P12 | leaving user's notices not dropped | Case 3 |
| P13 | final logout merge removed | 7 tests |
| P14 | logout merges into the wrong account | 5 tests |
| P15 | account cart deleted at logout | 11 tests |
| P16 | merge's old-guest lookup without `userId IS NULL` | Case 5 |
| P17 | sign-out failure no longer fails the action | failed-sign-out test, C6 |

Not re-run this round: earlier-round mutations M1, M2, M10 (metadata refresh, version guard) because `cart-core.ts` is unchanged; they were caught in the previous revision.

### Failed tests — classification (both pre-existing, neither related to this patch)

1. **`tests/integration/checkout-integrity-db.test.ts` — "checkout ignores a manipulated client-side price…"** (command: `npm test` / `npx tsx --test tests/integration/checkout-integrity-db.test.ts`, 1 of 2 tests fails). Actual failure: `This module cannot be imported from a Client Component module…` thrown from `node_modules/server-only/index.js` (the test does not stub `server-only`). **Pre-existing.** Evidence: the identical message is in the log of the TASK-002 baseline run taken before any TASK-003 change; the file and `lib/commerce/**` are untouched by this patch.
2. **`tests/seed-admin.test.ts`** (`npx tsx --test tests/seed-admin.test.ts`). Actual failure: importing `db/seed.ts` runs it at import time and it throws `DATABASE_URL is not defined.`; with `DATABASE_URL` set it throws `SEED_PASSWORD is required…`. **Pre-existing**, environmental. Evidence: same failure in the TASK-002 baseline log; the failure message changes as each variable is supplied; the files are untouched. **Correction to earlier reports:** they described this only as "needs `SEED_PASSWORD`"; it needs both variables, and because the import executes the dev seed I did not run it with both set against the test database.

No other failures occurred in any run listed above. (PostgreSQL in the sandbox stopped between tool calls several times; every affected run was restarted and re-run, and no result in this report comes from a run against a stopped database.)

## 9. TASK-001 status

Intact. Ledger 14/14; `phase3/5b/5c` 6/6, 8/8, 7/7; protected files unchanged; lifecycle tests assert no stock change and zero `InventoryTransaction` rows from logout/replay flows.

## 10. TASK-002 status

Intact. `cart-persistence-db` 28/28; the 11 original real-stack checks pass; `userId IS NULL` ownership, account-by-`userId`, cookie shape validation, atomic merge and `Cart.version` guards unchanged (the merge lookup and version-guard mutations P16/M10 are caught).

## 11. Environment limitations

- No real browser; the real-stack script replays Server Actions over HTTP with a cookie jar.
- The real stack covers the retirement-failure fail-closed path (T3-E, real Auth.js + real DB triggers) but **cannot** make `auth()` throw or the cookie store unreadable; those paths (C1, C5) are covered in the integration suite, where `@/auth` and `next/headers` are stubbed. They are not proven against real Auth.js.
- Whether Next.js delivers `Set-Cookie` mutations when a server action throws was not tested; the design does not depend on it (cookie rotation happens only after a successful sign-out, and retirement is in the database).
- HTTPS termination and the `Secure` cookie attribute were not exercised.
- Build env used placeholder `AUTH_SECRET` and `NEXT_PUBLIC_APP_URL`.

## 12. Remaining limitations / risks

1. **Retired, not revoked.** After retirement the old id can still be accepted as a *new* guest identity (section 4). Full revocation needs an additive table/migration, not implemented.
2. **Failed logout can discard a pending guest cart.** If the final merge failed and retirement then succeeded but Auth.js sign-out failed, the user remains signed in and the abandoned guest items are not recovered by the retry (their merge had already failed). This is the price of retiring before sign-out; the account cart is untouched.
3. **No garbage collection** of `retired_<uuid>` rows (unchanged from earlier revisions; unreachable but retained).
4. **A hard database outage during logout now blocks logout** (fail closed by design) until the database is back, because retirement needs it.
5. Pre-existing and unchanged: project-wide lint error in `components/ui/image.tsx`; the two failing tests above; `/images/placeholder.jpg` is referenced as the cart placeholder but does not exist in `public/`.

## 13. Final status

**COMPLETED WITH LIMITATIONS.** `signOutAction` fails closed on `auth()` exceptions, unreadable guest cookie and retirement failure, retires the old guest identity before Auth.js sign-out, and keeps TASK-001/002/003 behavior intact. Archive file count, size and MD5 are recorded in the delivery message and in the standalone copy of this report (an archive cannot contain its own checksum).
