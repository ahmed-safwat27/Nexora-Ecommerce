# Phase 4D checkpoint - customer address book (dedicated Address table)

Base: `Nexora_PHASE4C_checkpoint.zip`. A clean pre-change backup, `Nexora_PRE_PHASE4D_backup.zip` (identical to the 4C
checkpoint), was created before any schema work. All earlier checkpoints are preserved. Full design, migration, rollback and
verification procedure: **`docs/address-book.md`**.

## Modified / added files

Schema and data: `prisma/schema.prisma` (+ `Address` model, `User.addresses` relation, no other column changed),
`prisma/migrations/20261128090000_add_address_book/migration.sql` (new), `scripts/address-backfill.sql` (re-runnable backfill),
`lib/generated/prisma/**` (regenerated; reproducible, see below).

Application: `lib/addresses/{address-book,location,mapping,form-state}.ts` (new), `lib/actions/address.actions.ts` (new),
`lib/actions/profile.actions.ts` (address now goes to the default Address row), `lib/actions/order.actions.ts` (**one line
removed**: the overwrite of the saved address), `lib/validators.ts` (+ `addressBookSchema`, `addressIdSchema`,
`MAX_ADDRESSES_PER_USER`), `app/(root)/checkout/page.tsx` and `app/(root)/account/profile/page.tsx` (read the default address via
`getSavedAddress`), `app/(root)/account/addresses/page.tsx` (new), `app/(root)/account/layout.tsx` (nav link),
`components/account/{address-book,address-form}.tsx` (new), `lib/i18n-dictionaries/{en,ar}.ts` (+ 38 keys each).

Tests: `tests/address-book-unit.test.ts`, `tests/address-book-guards.test.ts`, `tests/integration/address-book-db.test.ts`,
`tests/integration/address-migration-db.test.ts` (new); `tests/integration/cart-lifecycle-db.test.ts` (expected public-action list
only: added the read-only `getCartItemCount`; cart runtime code untouched); `tests/checkout-form-reliability.test.ts` (one 4C
assertion updated: the shared phone rule now has a third consumer).

Not changed (verified by diff against 4C): cart, commerce, pricing, shipping, stock, coupons, COD, Paymob and all of
`lib/payments/**`, payment events, order idempotency, `Order`/`Payment` models, the Maps loader and CSP, `proxy.ts`, the checkout
form and the map picker, `package.json` and the lockfile. No new dependency.

## What was built

- **Model:** `Address` (user-owned, optional label, name, street, city, postal code, country, optional phone, optional pin with
  formatted address and place id, default flag, timestamps). **No foreign key to or from `Order`.**
- **Database rules:** partial unique index (one default per user, not a compound unique), pair/range/metadata/blank CHECK
  constraints, `ON DELETE CASCADE` to `User`, list index.
- **Backfill:** additive `INSERT ... SELECT` of every valid legacy `User.address` as that user's default; legacy column untouched;
  re-runnable script; counts reported through a NOTICE.
- **Actions:** create, update, delete, set default (+ a server-side `listAddresses` data function). Session-only ownership,
  UUID-validated ids, Zod, curated messages, no address contents in logs, revalidation, per-user row lock, 10-address cap.
- **Profile:** name on the user, address edited in place on the default row, pin kept while street and city are unchanged.
- **Checkout/profile reads:** default address, legacy only when the customer has no rows. **Checkout no longer overwrites the saved
  address** and does not save addresses implicitly.
- **UI:** `/account/addresses`: list, add, edit, delete (inline two-step confirmation), set default, default badge, custom or
  localized-fallback label, "map pin saved" indicator (no coordinates shown), empty/pending/success/error states, bilingual,
  RTL-safe, mobile layout. The address form keeps typed values on a failed save and reuses the single existing map picker.

## Bugs found by the real-database tests and fixed in this phase

`decideLocation` returned the whole stored row when it preserved a pin, and callers spread it into the update, which silently
re-applied the OLD name, label and phone over the customer's edits (a profile save that kept the pin would have discarded name
and phone changes). It now returns only the four map fields; a unit test and the database tests cover it, and removing the fix
fails 4 tests.

## Verification (exact)

| Check | Result |
|---|---|
| `npx prisma generate` (engine path pre-set, see limits) | exit 0; output identical to the committed client |
| `npx prisma validate` | schema valid |
| `npx tsc --noEmit` | exit 0 |
| `npx eslint` | exit 0, zero warnings, no rules suppressed |
| `npm test`, no database (dummy `DATABASE_URL`, `SEED_PASSWORD`) | exit 0: 678 tests, 672 pass, 0 fail, 6 skipped (Phase 4C: 607 / 601 / 0 / 6) |
| `npm test` against PostgreSQL 16.15 (fresh database, all 16 migrations, `TEST_DATABASE_URL`) | exit 0: 826 tests, 826 pass, 0 fail, 0 skipped by the runner (Phase 4C: 676 / 675 / 1 fail) |
| `next build` (placeholder env) | exit 0; `/account/addresses` and `/checkout` built |
| `npm audit` | exit 1: 8 vulnerabilities (4 moderate, 4 high), **identical to the untouched Phase 4C tree** (see below) |

New tests: 71 without a database, 150 with one (unit 29, guards 42, address database 64, migration 15). Mutation checks: removing the
per-user row lock fails all 3 concurrency tests; reverting the location fix fails 4 tests.

Database-backed tests that ran against real PostgreSQL: migration and backfill (20 seeded legacy shapes plus orders), address CRUD,
ownership and IDOR rejection, one-default-per-user (including raw SQL attempts and genuinely parallel transactions), coordinate
preserve/invalidate, profile save, checkout default-address read with legacy fallback, the real `placeOrderAction` (a successful
order leaves addresses and the legacy copy untouched, and the order snapshot is unchanged by later edits, profile saves and
deletes), schema-versus-database introspection, and all the pre-existing integration tests (idempotency, manipulated price, coupon
concurrency, inventory ledger, payment events, notifications, cart).

Still marked SKIP even with a database (they need a running server): the three HTTP redirect/canonical-page suites.

### Pre-existing versus new

- The Phase 4C database failure (`getCartItemCount` missing from a stale expected list) is fixed by updating only that list.
- **`npm audit` is pre-existing and unchanged**: `package.json` and `package-lock.json` are byte-identical to 4C and the 4C tree reports
  the same 8 findings. They come through the `prisma` and `shadcn` CLI tooling (`effect`, `mysql2`, `minimatch`, `ts-morph`);
  no application code imports them. They were not touched because dependency changes are outside this phase; `npm audit fix`
  should be a separate, reviewed maintenance task.
- Nothing newly failing was introduced.

## NOT verified (honest limits)

- **`prisma migrate deploy` / `migrate status` / `migrate diff` were NOT run.** The Prisma schema engine binary could not be
  downloaded in the review sandbox (`binaries.prisma.sh` unreachable), and this CLI has no WASM engine. The migration SQL was
  verified by applying it to real PostgreSQL 16 (migration test and database tests), and the Address model was compared with the
  migrated table by introspection, which is **not** the same as `prisma migrate diff`. `prisma generate` ran only because the engine
  path was pre-set to an existing file (generate never executes it). The exact local procedure to run the real commands is in
  `docs/address-book.md` section 4.
- **No browser.** The Address Book UI, its RTL layout, focus behavior and the map picker inside the form were not exercised in a
  browser; nothing beyond server rendering and source-level checks covers them. Final browser QA is part of the final Phase 4 stage.
- Not tested against real production data (none was accessed). The migration was tested on 20 synthetic legacy shapes.
- **Corrected in Phase 4D.1:** the original claim here, that re-running the backfill after deploy covers a legacy write by a
  still-running old instance, was wrong for customers who were already migrated (the backfill skips them and the new
  application keeps reading the stale `Address` row). The deployment procedure below is the corrected one; see
  `CHECKPOINT_PHASE4D1.md`.

## Remaining limitations

- The profile form is still uncontrolled, so a failed profile save can reset typed values (the address form and checkout are fixed).
- No choice among several addresses at checkout and no explicit "save this address" at checkout: Phase 4E.
- The 10-address cap is a guard, not a stated product rule.
- Postal code and country rules are unchanged; Paymob still receives "مصر" unmapped.
- `User.address` is kept as a read-only fallback and is not dropped in this phase.

## Migration and rollback note

Forward-only and additive. **Deployment order (corrected in Phase 4D.1; this is a stop-and-start deployment for the application,
not a rolling one):** drain and stop every Phase 4C (pre-4D) application instance, back up, `npx prisma migrate deploy` (read the
backfill NOTICE), run `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/address-rollout-check.sql` and require both counts to be
0, and only then start the Phase 4D application. `scripts/address-backfill.sql` stays insert-only and does not reconcile an
already-migrated customer; if the gate reports stale addresses, do not start the new application and follow
`docs/address-book.md` section 3. Rollback: deploy the previous app version and `DROP TABLE "Address";`; first copy default
addresses back into `User.address` with the SQL in `docs/address-book.md` section 5 (tested) if post-migration edits must be kept.
