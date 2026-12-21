# Phase 9 database verification

Environment: PostgreSQL 16.16 (Ubuntu), disposable databases only, synthetic data, no production or customer data.

## 0. What could and could not be run

| Item | Status | Detail |
|---|---|---|
| `prisma validate`, `prisma generate` (7.9.1) | **PASS with a stub engine** | Run with `PRISMA_SCHEMA_ENGINE_BINARY` pointing at a failing stub, because the download is unreachable. These two commands do not need the schema engine to do their work. |
| `prisma migrate status` / `migrate deploy` / `migrate diff` | **BLOCKED** | The official schema engine must be downloaded from `binaries.prisma.sh`: `getaddrinfo ENOTFOUND binaries.prisma.sh`. No matching engine exists in any local cache (`~/.cache/prisma/…/e922089b7d7502aff4249d5da3420f6fa55fc6ad` is empty). `@prisma/schema-engine-wasm@7.9.1` does not exist on npm and no other version was substituted. |
| Migration SQL replay | **PASS** | All 23 migrations applied in lexical order with `psql -v ON_ERROR_STOP=1`. **This is not equivalent to `prisma migrate deploy`**: it proves the SQL and its data effects, not Prisma's `_prisma_migrations` bookkeeping or checksum validation. |

To close the BLOCKED row, run on a machine that can reach `binaries.prisma.sh`:
`npx prisma migrate deploy` on an empty database, then `npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code`
(syntax per Prisma 7.9.1; exit code 0 = no drift). Expected after Phase 9: no output for the eight findings below.

## 1. Commerce schema drift (C2)

The eight findings from the earlier investigation were verified against the Phase 8 `schema.prisma`, the migration SQL and the
live catalog produced by replaying the migrations:

| # | Object | schema.prisma (before) | Database | Root cause | Resolution |
|---|---|---|---|---|---|
| 1 | `Cart_sessionCartId_idx` | not declared | plain btree exists | created by `20260810100309_add_cart`; later superseded by unique index `cart_session_cart_id_key` (`20260814214100_cart_identity_constraints`) | **declared** in the schema (`@@index(..., map:)`); DB untouched |
| 2 | `Cart_userId_idx` | not declared | plain btree exists | same, `cart_user_id_key` | same |
| 3 | `AdminAuditEvent.metadata` | `@db.Json` | `jsonb` (migration says `JSONB`) | schema annotation wrong | `@db.JsonB`; DB untouched (json would be a lossy conversion of an audit column) |
| 4-8 | `updatedAt` on Category, Coupon, Payment, Product, ProductVariant | `@updatedAt` only | `NOT NULL DEFAULT CURRENT_TIMESTAMP` | migrations explicitly create the default; `tests/integration/reconciliation-constraints-db.test.ts` runs a raw `INSERT INTO "Payment"` that **relies** on it | `@default(now()) @updatedAt`; DB untouched |

**Decision: schema-only alignment, no new migration, no edited migration, no DB change.** Dropping the defaults or the indexes
(what an unreviewed `migrate dev` would generate) would break a raw insert or silently delete an index. The two Cart indexes are
redundant with the later unique indexes; whether to drop them is a separate reviewed decision (check `pg_stat_user_indexes.idx_scan`
over a full business cycle first). Class: FIXED_AND_TESTED (schema), with the official `migrate diff` confirmation **BLOCKED**.

Evidence: `tests/integration/schema-catalog-alignment-phase9.test.ts` derives its expectations **from `schema.prisma`** (every
`@updatedAt` default, every Json column type, every declared index/unique name) and compares them with the live catalog (12 checks).
**Negative control:** against the original Phase 8 schema, 9 of 12 fail; against the aligned schema all 12 pass.
`tests/migration-immutability-phase9.test.ts` freezes the SHA-256 of all 23 Phase 8 `migration.sql` files.

## 2. Fresh database (C3.1)
23 migrations applied to an empty database: 24 tables, 92 indexes, 107 constraints, 1 trigger (`SupportMessage` field-immutability trigger, BEFORE UPDATE), 18 enums,
1 function. **PASS.** `nexora_p9_test` also passed 1,557 automated tests (see CHECKPOINT_PHASE9.md).

## 3. Upgrade rehearsals (C3.2), `scripts/phase9-qa/db-rehearsal.sh`

**Leg A: Phase 4D address rollout.** State after migration 15 with synthetic legacy `User.address` JSON (one valid, one invalid, one NULL,
plus a non-object in the first manual run), then migrations 16 to 23.
* `User` rows byte-identical by hash before/after; `Order` rows identical.
* Backfill created exactly the valid addresses (2 of 5 in the larger manual run; 1 of 3 in the script); invalid, NULL and non-object values were skipped and kept untouched; the migration NOTICE reports counts only.
* `scripts/address-rollout-check.sql` gate: `not_migrated_valid_legacy = 0`, `stale_default_address = 0`.
* `pg_dump --schema-only` identical to a fresh replay (696 lines).

**Leg B: Phase 7 to Phase 8.** State after migration 21 with a one-conversation-per-customer support dataset, then migrations 22 and 23.
* 4 messages unchanged (count and content hash). `seq` backfilled 1..n per conversation; cursors correct (`messageSeq 3, lastCustomerSeq 3, lastAdminSeq 2, adminReadSeq 2`), consistent with the legacy unread counters.
* Schema dump identical to a fresh replay.

## 4. Phase 8 rollback (disposable copies only)
`scripts/phase8-support-rollback.sql` on a copy of the migrated database: runs; `RESOLVED` becomes `CLOSED`; unread counters rebuilt;
**all messages preserved (identical hash)**; resulting schema equals the pristine Phase 7 schema **except 12 added enum-value lines**, which
is the documented limitation (PostgreSQL cannot drop enum values). **Guard:** with a customer holding two conversations the script refuses and
leaves schema and rows untouched. Documentation defect fixed: the command must **not** include `psql -1` (the script manages its own transaction;
`-1` only adds two transaction warnings).

## 5. Backup and restore
`pg_dump -Fc` of a populated database (24 tables, 36 rows: users, orders, payments, support threads, addresses, products) restored into a
separate database with `pg_restore --exit-on-error`:
* row counts identical in all 24 tables; content hashes identical for User, Order, Payment, SupportConversation, SupportMessage, Address, Product;
* schema identical except one `CHECK` rendered with different redundant parentheses (`((A AND B) AND C)` vs `(A AND B AND C)`), the same predicate;
* **the production build was run against the restored copy**: pg_stat_activity showed all 3 app connections on the restored database; the 32-page
  sweep and the IDOR checks passed against it.
Operational procedure and schedule: `docs/phase9-operational-readiness.md` §3.

## 6. Limitations
* `_prisma_migrations` was never created in these databases; `scripts/ops-health-queries.sql` check 10 skips itself when the table is absent and was therefore **not exercised against a real Prisma-deployed database**.
* A restore of a *production-sized* dataset (time, disk, locks) was not measured.
* Row-level data from Phase 4D to Phase 6 upgrades beyond the two legs above was not rehearsed; the schema parity check covers structure for any starting state reachable by the same migrations.
