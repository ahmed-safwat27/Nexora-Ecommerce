# CHECKPOINT — TASK-001: Inventory Ledger Integrity

**Final status: COMPLETED WITH LIMITATIONS** (see section 10).

## 1. Task objective

Make every stock mutation caused by the order lifecycle (checkout, cancellation) produce a matching
`InventoryTransaction` ledger row, written atomically in the same database transaction as the stock
change, without weakening existing checkout concurrency protections or cancellation idempotency.
Explicitly out of scope: redesigning inventory/checkout, building Nexora Sense, backfilling history.

## 2. Root cause

Two stock writes never called any ledger code:

- `createOrder` (`lib/actions/order.actions.ts`) decremented stock with a conditional `updateMany` and wrote no ledger row.
- `updateOrderStatusAction` (`lib/actions/admin.actions.ts`) restored stock on cancellation with a bare `updateMany` and wrote no ledger row.

Only the admin adjustment and product-editor paths wrote ledger rows, so the ledger covered manual
changes but not order-driven ones. There is no return/refund inventory flow in the project (not touched).

## 3. Files changed

| File | Change |
|---|---|
| `lib/admin/inventory.ts` | Added `deductVariantStock` and `restoreVariantStock` (guarded stock update + ledger insert on the caller's transaction client) and a compile-time guard rejecting non-transaction clients. |
| `lib/actions/order.actions.ts` | Checkout stock claim now uses `deductVariantStock` (reason `SALE`); order number generated before the stock loop so it can go in the ledger note. Error code/message unchanged. |
| `lib/actions/admin.actions.ts` | Cancellation restock now uses `restoreVariantStock` (reason `RETURN`). Status-claim logic unchanged. |
| `prisma/schema.prisma` | `InventoryReason` gains `SALE` (one line). |
| `prisma/migrations/20261024090000_inventory_reason_sale/migration.sql` | Additive `ALTER TYPE "InventoryReason" ADD VALUE 'SALE';`. |
| `tests/integration/inventory-ledger-db.test.ts` | New: 14 tests running the real server actions against PostgreSQL. |
| `CHECKPOINT_TASK_001.md` | This file. |

`git diff --stat`: 4 modified tracked files (+86 / −7), 2 new paths (migration, test file), plus this document.

## 4. Architecture decisions (approved)

- **`SALE` enum value kept.** No existing reason describes a sale; reusing one would mix sales into manual adjustments.
- **Order linkage via `note`** (`Order NX-…` for sales, `Order NX-… cancelled` for restocks). No `orderId`/`orderItemId` column in this task. Structured linkage is a possible future improvement (it would also allow a DB-level uniqueness guarantee per order/variant/reason).
- **Cancellation uses existing `RETURN`.** Semantic limitation: a cancellation restock and a physical customer return are different business events sharing one reason; they are distinguishable only by actor and note.
- **Type-level transaction guard.** `Prisma.TransactionClient & { $connect?: never }`. In Prisma 7 the transaction client omits `$connect/$disconnect/$on/$use/$extends` (it *keeps* `$transaction`), so `$connect` is the discriminator. The root `PrismaClient` and the `prisma` singleton are now compile errors; the `tx` of an interactive transaction is accepted. Locked by a `@ts-expect-error` test (verified to fail `tsc` if the guard is weakened). It is compile-time only and cannot stop untyped JS callers.

## 5. Transaction guarantees

- Both helpers run on the `tx` of the transactions that already existed. No new transaction layers; no isolation level changed (checkout stays `Serializable`; cancellation stays at the default level; the `Serializable` option in `admin.actions.ts` belongs to `updateProductAction`, not cancellation).
- Stock change is one statement, `UPDATE … WHERE <guard> RETURNING stock` (`updateManyAndReturn`), keeping the original guard (`status = ACTIVE AND stock >= qty` for sales). `stockBefore`/`stockAfter` come from the row actually updated, satisfying the DB check `stockAfter = stockBefore + adjustment`.
- Guard matches zero rows → helper returns `null`, no ledger row written (checkout then throws the original `STOCK_CHANGED`; cancellation skips a variant that no longer exists, as before).
- Ledger insert throws → the surrounding transaction rolls back the stock change (and the order / status change). Verified by forcing real DB-level failures of the ledger insert (temporary `CHECK` constraint), not mocks.

## 6. Concurrency / idempotency

- **Checkout:** atomic conditional decrement and `Serializable` isolation preserved. Test G: 8 simultaneous checkouts on a variant with 3 units → no overselling, final stock = 3 − successful orders, one `SALE` row per successful order, ledger sum = stock delta. Test G2: 6 parallel deductions of the last unit → exactly one succeeds.
- **Cancellation:** stock is restored only by the caller that wins the status claim (`updateMany where status = <read status>`). Sequential repeat: restoration branch skipped (status already `CANCELLED`). Concurrent repeats: the loser blocks on the row lock, re-evaluates the `WHERE` and matches 0 rows. Test E covers sequential and 3-way concurrent cancellation (exactly one `RETURN` row, stock restored once).

## 7. Migration details

`ALTER TYPE "InventoryReason" ADD VALUE 'SALE';` — a single additive statement, appended last (matches the order in `schema.prisma`). Timestamp `20261024090000` sorts after the latest existing migration (`20260823190000`); `migration_lock.toml` provider is `postgresql`.

**Verification actually performed (PostgreSQL 16, throwaway database, not production):**
- `prisma validate` — **ran for real**: schema valid.
- All 14 prior migrations replayed on a fresh DB, then the new migration applied alone inside a single transaction (`psql --single-transaction`) — OK.
- Data preservation: 5 pre-existing `InventoryTransaction` rows (one per old reason) had identical count and checksum before/after.
- `pg_dump -s` before vs after: the only difference is the added enum label `'SALE'` (plus random `\restrict` nonce lines `pg_dump` emits in every dump).
- All 13 enums in `schema.prisma` compared with the migrated DB, including label order: 0 mismatches. The regenerated client contains `SALE`.
- `SALE` is usable after commit.

**NOT verified (blocked by the environment):** the Prisma CLI migration workflow (`prisma migrate status/diff/deploy`) needs the schema-engine binary from `binaries.prisma.sh`, which is unreachable here. Running those commands with a stub engine exits 0 but prints nothing, so those results are **not** counted as verification. In particular, Prisma's own "migrations ≡ schema.prisma" drift check was not run; run `npx prisma migrate status` / `migrate deploy` against a dev database in a normal environment. After pulling, run `npx prisma generate` (the generated client is git-ignored and excluded from the ZIP).

## 8. Tests actually run and results

Environment: local PostgreSQL 16 (throwaway), all 15 migration files applied with `psql`; Node 22; `npm ci --ignore-scripts`; `prisma generate` with the engine check bypassed (generation only).

| Command / scope | Result |
|---|---|
| `tests/integration/inventory-ledger-db.test.ts` (new) | **14/14 pass** |
| Negative control: same file against the *original* action code | 9 of 12 then-existing tests failed (all ledger-dependent ones), proving the tests detect the bug |
| `commerce-db`, `notifications-db`, `support-db` integration tests | pass |
| `checkout-integrity-db.test.ts` | 1 pass, 1 fail — the failure is the pre-existing `server-only` import error, **identical on the original uploaded code** |
| `scripts/phase3-concurrency-check.mjs`, `phase5b-admin-integration-check.mjs`, `phase5c-resilience-check.mjs` | 6/6, 8/8, 7/7 pass |
| `npm test`, DB enabled + `SEED_PASSWORD` set | 148 tests, 147 pass, 1 fail (the pre-existing `server-only` failure above) |
| `npm test`, no env vars (default) | 133 tests, 127 pass, 5 skipped, 1 fail (`seed-admin`, needs `SEED_PASSWORD`) — identical to the pre-change baseline |
| `npm run typecheck` | clean |
| `eslint` on all changed files | clean |
| `eslint` whole project | 1 error in `components/ui/image.tsx` (`react-hooks/set-state-in-effect`) — **identical on the original code; file untouched** |

## 9. Build verification

`npm run build` (Next.js 16.3.2, Turbopack) with dummy env values (`DATABASE_URL` → throwaway DB, placeholder `AUTH_SECRET`, `NEXT_PUBLIC_APP_URL=https://example.com`): **succeeded** — compiled in 48s, TypeScript 21s, 34/34 static pages, `BUILD_ID` written, no source files modified by the build. (A first attempt was interrupted when the sandbox was recycled; it was not a build failure. The result above is from the complete second run.)

## 10. Remaining limitations

1. **Legacy data.** Orders created before TASK-001 reduced stock without `SALE` rows. Cancelling such an order now writes a `RETURN` row with no historical `SALE` counterpart. No backfill was done (out of scope).
2. **Initial stock has no ledger entry.** Stock set when creating a product, when adding a variant in the product editor, and in `db/seed.ts` is not ledgered. Not order-driven; left unchanged.
3. **Deleting a sold product now fails.** `InventoryTransaction → ProductVariant` is `ON DELETE RESTRICT`. Verified: before TASK-001, a product with orders but no ledger rows could be deleted (order items keep a snapshot, no FK); now a product with a `SALE` row is rejected with Prisma `P2003`. The same restriction already applied to products with admin adjustments. `deleteProductAction` does not catch it, so the admin sees the generic `app/error.tsx` page, not a specific message. **Inventory history is never lost** (transaction rolls back; asserted by test H). Safe alternative today: set the product Status to `ARCHIVED` in the product editor (`archiveProductAction` exists but has no UI caller). Not fixed here: the action is a bare `Promise<void>` form action with no channel for a message, so a real fix needs a UI/product decision (disable Delete for sold products, or archive-on-delete). Separate task.
4. **Admin inventory page wording.** The "Last adjustment" column shows the newest ledger row of any reason (now e.g. `-3 · SALE`), and its empty state still reads "No manual adjustments". UI intentionally unchanged.
5. **Order linkage is text-only** (order number in `note`), and `RETURN` is shared between cancellations and physical returns (see section 4).
6. **Duplicate cancellation** does not restore stock twice, but (pre-existing behavior) still re-stamps `cancelledAt` and writes another audit event. Unchanged.
7. **Stale comment** in `scripts/phase3-concurrency-check.mjs` still describes the old `updateMany`. Unchanged.
8. **Pre-existing baseline failures, not caused by this task:** `checkout-integrity-db` `server-only` import; `seed-admin` without `SEED_PASSWORD`; ESLint error in `components/ui/image.tsx`.
9. **Not verified here:** Prisma CLI migration workflow (section 7).

## 11. Final task status

**COMPLETED WITH LIMITATIONS.** The ledger-integrity objective is met and verified against a real database. The limitations above are documented, scoped out by instruction, or require a separate task.
