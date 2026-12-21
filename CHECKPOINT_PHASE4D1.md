# Phase 4D.1 checkpoint - migration rollout safety review (address book)

Base: `Nexora_PHASE4D_checkpoint.zip`, left untouched (this tree is a copy). Full procedure and reasoning: **`docs/address-book.md`
section 3, "Safe rollout (Phase 4D.1)"**. This is a narrow migration/deployment hardening task; Phase 4E was not started.

## Result in one paragraph

The finding is real and reproduced against PostgreSQL. The backfill is insert-only and skips every user that already has an
`Address` row, so a Phase 4C instance that writes a newer `User.address` after the customer was migrated leaves a stale `Address`
row that the new application keeps serving. **Decision: no reconciliation; fix it by rollout order.** Every Phase 4C instance is
drained and stopped *before* `prisma migrate deploy`, so the migration's own backfill sees the final legacy values; a read-only SQL
gate then verifies it before the new application receives traffic. The backfill still never overwrites anything. No application
code, schema, migration, dependency, payment, cart, inventory or pricing file changed.

## Audit

| Question | Finding |
|---|---|
| Who writes `User.address` after Phase 4D? | Only `deleteAddress` (sets it to NULL when the last address is deleted, `lib/addresses/address-book.ts`). Checkout no longer writes it; the profile writes `Address`. Nothing else in `app/`, `lib/`, `components/`, `db/`, `scripts/`. |
| Who wrote it before (Phase 4C)? | Profile save (whole-column replace) and every successful order (`createOrder`), per `docs/address-book.md` section 2. The 4C source is not in this archive, so that list is taken from the Phase 4D documentation and checkpoints, not re-read from 4C code. |
| What does the migration backfill do? | Inserts one default `Address` per valid legacy object, for users with no `Address` row (`NOT EXISTS`). Correct and idempotent; it cannot refresh an already-migrated user. |
| Was the documentation accurate? | No. `scripts/address-backfill.sql`, `docs/address-book.md` and `CHECKPOINT_PHASE4D.md` said that re-running the script after the deploy picks up an address an old instance saved during the rollout. True only for customers with no row. The deploy order (migrate, deploy app, re-run backfill) was unsafe for migrated customers. `docs/release-readiness.md` and `README.md` gave a plain migrate-then-start sequence. |
| Reader behavior | `getSavedAddress` returns the default `Address` and falls back to legacy only when the customer has no rows (preserved, unchanged). |

### Why not overwrite or reconcile

- With an `Address` row present nothing distinguishes "stale copy of an older legacy value" from "address edited in the new app".
  Blind upsert would destroy real edits (mutation-checked below: a blind overwrite fails 7 of the 16 database tests).
- Timestamps cannot tell them apart: verified with the real data layer, an address created by the new application has
  `createdAt = updatedAt`, identical to an untouched migrated row.
- A reliable marker needs a schema change, which the audit did not prove necessary: the ordering removes the problem.

## Deployment procedure (corrected)

This release is a stop-and-start deployment for the application, not a rolling one:

1. Inventory every process running Phase 4C code against the database (instances, previews, staging, workers, cron, shells).
2. Put the site in maintenance and drain: all Phase 4C instances stopped and in-flight requests finished; cross-check
   `pg_stat_activity`.
3. Back up (after the drain, so the backup holds the final legacy values).
4. `npx prisma migrate deploy` and read the backfill NOTICE. The backfill now sees every customer's final legacy value.
5. `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/address-rollout-check.sql`; both counts must be 0.
   `not_migrated_valid_legacy > 0` only: run the insert-only `scripts/address-backfill.sql`, check again.
   `stale_default_address > 0`: stop, do not start the new app (recovery below).
6. Deploy and start the Phase 4D application, smoke-check, open traffic.
7. Never start a Phase 4C instance against this database again; never run the gate after launch (a difference is then normal).

If the gate reports stale addresses **and the new app has never run**: stop the straggler, then run the documented single psql session
(gate, `BEGIN`, `scripts/address-prelaunch-refresh.sql`, `scripts/address-backfill.sql`, `COMMIT`, gate). The refresh deletes a
flagged user's row only if it is the user's only row, is the default, and has `updatedAt = createdAt`; the backfill rebuilds it from
legacy in the same transaction; it fails closed without the gate run in the same session. **After launch** do not run these
scripts; reconcile customers individually with support.

## Exact changes

| File | Change |
|---|---|
| `scripts/address-backfill.sql` | Comment header only: states it is insert-only and does **not** reconcile, and points to the rollout order. The `INSERT` statement is byte-identical to Phase 4D (verified with `diff`; a test also pins it to the migration). |
| `scripts/address-rollout-check.sql` | **New.** Read-only gate. Same legacy derivation as the backfill (a test asserts they match), compares the 10 migrated columns with each default row, writes only a session TEMP table, prints counts only. |
| `scripts/address-prelaunch-refresh.sql` | **New.** Guarded pre-launch recovery (above). Fails closed; only ever deletes from `Address`. |
| `docs/address-book.md` | Section 3 rewritten: finding, decision, why not reconcile, required sequence, gate-failure handling, why not zero-downtime; rollback note on later roll-forward; known limitation added. The old "Deploy order" is removed. |
| `CHECKPOINT_PHASE4D.md` | Corrected the deployment order, the "NOT verified" bullet that made the unsafe claim, and pointed here. |
| `docs/release-readiness.md`, `README.md` | One short note each: the address book changes the plain migrate-then-start order (stop old instances first). |
| `tests/integration/address-rollout-db.test.ts` | **New**, 16 real-PostgreSQL tests (below). |
| `tests/address-rollout-guards.test.ts` | **New**, 12 static tests (no database): migration checksum pinned, backfill insert-only, gate read-only and identical derivation, refresh guards, documented step order, recovery block, checkpoint order. |

Unchanged (diffed against the Phase 4D archive): `prisma/schema.prisma`, **every migration file including
`20261128090000_add_address_book/migration.sql`** (sha256 `b49633dd...842d`, so Prisma's checksum of an already-applied migration is
safe), `lib/**` (including `lib/generated`), `app/**`, `components/**`, `package.json`, `package-lock.json`, every other test. No
dependency added, no schema change, no payment, cart, inventory or pricing code touched. Address ownership, transaction locking,
the partial unique index, the CHECK constraints, order snapshots and the legacy fallback are untouched.

## Tests added (what each proves)

Database (`tests/integration/address-rollout-db.test.ts`, one private schema per scenario, the real Phase 4D migration SQL):

- **A. Reproduction.** Migrate, an old instance writes a newer legacy address, the backfill runs twice: the `Address` row is still the old
  one. The no-row straggler case is still imported. **F.** With the real `getSavedAddress`: the stale `Address` row wins over newer
  legacy; only a customer with no rows falls back to legacy.
- **B. Gate.** Flags the stale default and the un-migrated user; ignores in-sync users, NULL, arrays and unmigratable values;
  detects a change in text, phone or pin; treats whitespace/out-of-box normalization as in sync; changes no `User`, `Address`
  or `Order` row (fingerprint equal before and after).
- **C. Chosen sequence.** Legacy rewritten repeatedly before the drain: the migration captures the latest value, the gate reports 0/0, the
  backfill re-run is a no-op, order snapshots and the legacy column are unchanged.
- **D. New-app addresses protected.** After an edit and a second address are made in the new app, and even after a wrongly restarted old
  instance writes legacy again, the backfill changes nothing; the guarded refresh deletes neither the edited row nor the two-address
  book (even when the gate is wrongly run after launch); only the untouched user may be rebuilt.
- **E. Recovery.** Rebuilds exactly the stale user and imports the un-migrated one; unaffected users keep their very same row ids; the
  gate ends at 0/0; orders and legacy unchanged; atomic (a failure rolls the delete back); fails closed without the gate; the partial
  unique index still holds afterwards.

**Mutation checks** (scripts weakened, tests re-run, then restored and diffed): refresh without its guards fails 2 tests; a blind
overwrite backfill (the `NOT EXISTS` removed) fails 7 of 16; a gate that never flags fails 7 of 16.

Also executed by hand against a throwaway database: the gate command and the recovery block taken **verbatim from
`docs/address-book.md`** (stale user rebuilt, other user untouched, final gate 0/0).

## Verification (exact)

Environment: PostgreSQL 16.15, Node 22.23.5, a fresh database with all 16 migrations applied by `psql` in order.

| Check | Result |
|---|---|
| `npx prisma validate` | schema valid |
| `npx prisma generate` (engine path pre-set) | exit 0; `lib/generated` identical to the committed client |
| `npx tsc --noEmit` | exit 0 |
| `npx eslint` | exit 0, zero warnings, nothing suppressed |
| `npm test`, no database | exit 0: 690 tests, 684 pass, 0 fail, 6 skipped (Phase 4D: 678 / 672 / 0 / 6) |
| `npm test` against PostgreSQL (`TEST_DATABASE_URL`) | exit 0: 854 tests, 854 pass, 0 fail, 0 skipped (Phase 4D: 826 / 826) |
| `next build` (placeholder env, HTTPS app URL) | exit 0; `/account/addresses` and `/checkout` built |
| `npm audit` | 8 vulnerabilities (4 moderate, 4 high); `package.json` and the lockfile are byte-identical to Phase 4D, so these are the same pre-existing findings, not touched here |

## NOT verified (honest limits)

- **`prisma migrate deploy` / `migrate status` / `migrate diff` were not run.** The Prisma schema engine cannot be downloaded in this
  sandbox (`binaries.prisma.sh` unreachable). Migrations were applied with `psql`, and the migration test applies the SQL directly. The
  procedure in `docs/address-book.md` section 4 still has to be run on a machine with internet access.
- **The rollout sequence was proven in SQL, not on a live deployment.** The tests prove the data behavior of each step. They cannot
  prove that your platform has really stopped every Phase 4C instance; step 2 (platform instance list plus the `pg_stat_activity`
  cross-check) is an operational control. A pooler can keep idle connections that look like old instances.
- **I could not determine whether `20261128090000_add_address_book` is already applied anywhere** (staging or production). If it is,
  and Phase 4C instances still run there, run the gate in that environment now (the docs say how).
- The Phase 4C source is not in this archive; what 4C wrote to `User.address` comes from the Phase 4D documentation.
- The pre-launch refresh guards protect edited rows and multi-address books, **not** a row the new app created and nobody touched
  (indistinguishable from migration output). Its safety therefore also depends on the stated condition that the new app has never
  run against the database.
- Not tested on real production data, with a real connection pooler, or in a browser. No UI changed.

## Remaining limitations

- Not zero-downtime for writes: a write freeze (drain) is required. A zero-downtime variant needs a reviewed schema change (a marker
  column) and is a separate decision.
- A roll-forward after a rollback is not covered: the migration stays recorded as applied, so it needs its own reviewed procedure.
- Everything listed as remaining in `CHECKPOINT_PHASE4D.md` still applies. Phase 4E not started.
