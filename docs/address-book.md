# Address book (Phase 4D)

Customers can save several addresses. They live in a dedicated PostgreSQL `Address` table (approved
"Option B"), not in versioned JSON. Historical orders keep their own immutable JSON snapshot.

## 1. Data model

`Address` (`prisma/schema.prisma`, migration `20261128090000_add_address_book`):

| Column | Type | Notes |
|---|---|---|
| `id` | `uuid` PK | `gen_random_uuid()` |
| `userId` | `uuid` FK -> `User`, `ON DELETE CASCADE` | every address belongs to exactly one user |
| `label` | `varchar(40)` null | user text such as "Home address"; NULL = no label (UI shows a localized fallback; no fallback text is stored) |
| `fullName` `address` `city` `postalCode` `country` | `varchar(100/200/100/20/100)` | same rules as `shippingAddressSchema` |
| `phone` | `varchar(20)` null | normalized to ASCII digits (`lib/phone.ts`) |
| `latitude` `longitude` | `double precision` null | stored as a pair; double precision preserves legacy values exactly |
| `formattedAddress` `placeId` | `varchar(300)` null | map metadata, only with a pin |
| `isDefault` | `boolean` default false | |
| `createdAt` `updatedAt` | `timestamp(3)` | |

Index `Address_userId_updatedAt_idx` on `("userId", "updatedAt" DESC)` serves the per-user list and the foreign key.

### Rules enforced by the database (raw SQL, Prisma cannot express them)

| Object | Rule |
|---|---|
| `Address_one_default_per_user` | **partial unique index** `("userId") WHERE "isDefault" = true`: at most one default per user. Deliberately NOT a compound unique on `(userId, isDefault)`, which would also cap a user at one non-default address. |
| `Address_coordinates_pair_check` | latitude and longitude are both set or both NULL |
| `Address_latitude_range_check` / `Address_longitude_range_check` | -90..90 / -180..180; NaN and +/-Infinity are rejected |
| `Address_map_metadata_requires_pin_check` | `formattedAddress` / `placeId` only with a pin |
| `Address_required_text_not_blank_check` / `Address_label_not_blank_check` | no blank required text, no blank label |

The narrower Egypt delivery box stays an application rule (`lib/egypt-bounds.ts`) so it can change without a migration.

**There is no foreign key between `Order` and `Address`** (tests assert the only foreign key on `Address` is to `User`).
`Order.shippingAddress` stays an immutable JSON snapshot: editing or deleting an address never changes a past order.

### Keeping the raw-SQL rules in future migrations

Prisma does not model these objects, so a later `prisma migrate dev` must never drop them. After generating any future
migration, open its SQL and make sure it contains no `DROP INDEX "Address_one_default_per_user"` or
`DROP CONSTRAINT "Address_..._check"`. The integration test "the default-address index is partial and unique" fails
if the index disappears, and the migration test fails if a constraint is lost. This follows the repository's existing
precedent (`Payment_order_single_paid_collection`).

## 2. What read or wrote the legacy `User.address` before this phase

| Where | Was | Now |
|---|---|---|
| `app/(root)/checkout/page.tsx` | read `User.address` | `getSavedAddress(userId)`: default `Address`, legacy only if the customer has no address rows |
| `app/(root)/account/profile/page.tsx` | read `User.address` | same function |
| `lib/actions/profile.actions.ts` | replaced `User.address` wholesale (dropping the map pin) | `saveProfileAddress`: name on the user, address in the default `Address` row, updated in place |
| `lib/actions/order.actions.ts` (`createOrder`) | overwrote `User.address` after EVERY order | **removed**; the order keeps only its own snapshot |

Nothing else reads or writes the legacy column. The column is kept (read-only fallback) and is never dropped in this phase.

## 3. Migration and backfill

The migration is additive: `CREATE TABLE`, indexes and constraints, then one `INSERT ... SELECT` from `"User"`.
It never updates or deletes anything, never touches `"Order"`, and never modifies `"User"."address"`.

### Which legacy records are migrated

A legacy value becomes that user's **default** address only if it is a JSON object whose `fullName`, `address`, `city`,
`postalCode` and `country` are strings that, after trimming, satisfy the old length rules (2-100, 5-200, 2-100, 2-20, 2-100).
Nothing is invented: no label, no default text, no guessed coordinates.

| Legacy value | Result |
|---|---|
| NULL, JSON `null`, array, scalar, `{}` | not migrated (stays as is) |
| a required field missing, not a string, or breaking a length rule | not migrated; **left untouched in `User.address`** |
| valid, malformed optional phone (not 8-20 chars of `^\+?[0-9 ()-]+$`) | migrated **without** the phone |
| valid, coordinates not a pair of JSON numbers inside the Egypt box (21.5..32, 24.5..37), or out of range, or numbers stored as strings, or absurdly large | migrated **without** coordinates and without map metadata |
| valid, `formattedAddress`/`placeId` but no usable pin | migrated without them (metadata requires a pin) |
| valid with a pin on the box edge, e.g. (21.5, 37) | migrated with the pin |

Because the original JSON is never modified, nothing is lost when an optional part is dropped or a record is skipped.

The migration prints one `NOTICE` with counts only: `Phase 4D address backfill: N legacy address object(s) found, M address row(s) now in "Address", K left only in "User"."address"`.

### Expected counts (the verified scenario)

The migration test seeds 20 users: 3 non-objects (SQL NULL, JSON null, an array) and 17 objects, of which 12 are valid
and 5 are not (missing city, numeric city, one-letter name, `{}`, 4-character street). Result: **12 rows migrated, 5 objects
left in `User.address`**, order and legacy hashes identical before and after. Real data will give its own counts;
read the NOTICE.

### Re-runnable script (insert-only: it does NOT reconcile)

`scripts/address-backfill.sql` is the identical statement as a standalone, idempotent script. It skips every user who
already has **any** `Address` row, so it never duplicates and never overwrites an address a customer edited. A test asserts
the script and the migration contain the same statement.

It imports one thing only: a customer with a valid legacy address and **no** `Address` row at all. It cannot refresh a
customer who is already migrated, whatever happened to `User.address` afterwards (see the next section). Phase 4D said it
could "pick up an address an old app instance saved during the rollout"; that was only true for customers without a row.

### Safe rollout (Phase 4D.1): drain every Phase 4C instance BEFORE migrating

**The finding.** Phase 4C instances write `User.address` on every profile save and after every order (section 2). If one is
still running after the migration:

1. a customer's legacy address is migrated into `Address`;
2. the old instance saves a newer address into `User.address`;
3. the backfill runs again and skips the customer (a row exists);
4. the new application reads the `Address` row first (`getSavedAddress`), so it keeps serving the stale address.

The integration test `tests/integration/address-rollout-db.test.ts` reproduces exactly this, section A (SQL) and F (the real
reader).

**The decision: sequence, not reconciliation.** The backfill is deliberately **not** changed to overwrite existing rows:

- Once an `Address` row exists, nothing in the database distinguishes "a stale copy of an older legacy value" from "an
  address the customer edited in the new application". An unconditional overwrite (`ON CONFLICT DO UPDATE`, an `UPDATE ...
  FROM "User"`) would silently destroy real customer edits.
- Timestamps cannot tell them apart either. Verified against the real data layer: an address created in the new application
  has `createdAt = updatedAt`, exactly like an untouched migrated row, and app and database clocks differ.
- A reliable marker (for example a "migrated from legacy" column or a legacy-value hash) would need a schema change. The audit
  did not prove one necessary, because the problem disappears with the ordering below at the price of a short write freeze.

So the rule is: **at no moment may a Phase 4C instance write `User.address` after the migration has run.** That makes this
release a stop-and-start deployment for the application, not a rolling one: old and new instances must never serve customers
at the same time. (The migration itself is additive and harmless to a running Phase 4C instance; the hazard is only the legacy
writes that follow it.) The migration file is unchanged from Phase 4D (Prisma verifies its checksum).

#### Required sequence

1. **Inventory every process that runs Phase 4C code against this database**: web instances and every deployment alias or
   preview that points at it, a staging environment sharing it, workers, cron jobs, admin shells. All of them must be stopped.
2. **Drain.** Put the site in maintenance (or scale the Phase 4C application to zero), then wait until the platform shows no
   Phase 4C instance running and the longest request timeout has passed so no checkout or profile save is still in flight.
   Cross-check on the database. Only your own session and known tooling should remain; with a connection pooler idle
   connections can linger, so the platform's instance list is the authority and this is the second opinion:
   ```sql
   SELECT application_name, state, now() - state_change AS in_state, count(*)
   FROM pg_stat_activity
   WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend'
   GROUP BY 1, 2, 3 ORDER BY 3;
   ```
3. **Back up the database.** Taking the backup after the drain means it already contains the final legacy values.
4. **`npx prisma migrate deploy`.** Its backfill now sees the final legacy value of every customer. Read the `NOTICE` counts.
5. **Run the read-only gate** and require both counts to be 0:
   ```bash
   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/address-rollout-check.sql
   ```
   - `not_migrated_valid_legacy > 0` only: harmless; run `psql "$DATABASE_URL" -f scripts/address-backfill.sql`
     (insert-only), then run the gate again.
   - `stale_default_address > 0`: **stop. Do not start the new application.** Follow "If the gate reports stale addresses".
6. **Deploy and start the Phase 4D application, run the smoke checks, then open traffic.** From now on `Address` is the source
   of truth. `User.address` is a legacy fallback only (read for customers with no row; cleared when the last address is deleted).
7. **Never start a Phase 4C instance against this database again** (it would write a legacy value nobody reads). Do not run
   the gate after this point: a difference between the legacy value and the default address is then normal and means nothing.

If any pre-condition of step 1 or 2 cannot be met (for example a Phase 4C instance you cannot stop), do not migrate yet.

If the migration `20261128090000_add_address_book` was **already applied** to an environment that still had live Phase 4C
instances (staging, or production if it was applied early), run the gate there now. If the new application has not served
that database yet, treat any stale count exactly as below. If it has, see "after launch".

#### If the gate reports stale addresses

This means a Phase 4C instance wrote after the migration: the drain was incomplete.

**Before the new application has ever run against this database** (so every `Address` row is migration output): keep it
stopped, find and stop the straggler, confirm the drain again, then run the guarded recovery in one psql session:

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 <<'SQL'
\i scripts/address-rollout-check.sql
BEGIN;
\i scripts/address-prelaunch-refresh.sql
\i scripts/address-backfill.sql
COMMIT;
\i scripts/address-rollout-check.sql
SQL
```

The refresh deletes a flagged user's address row only if it is that user's **only** row, it is the default, and
`updatedAt = createdAt` (an edited row or a user with a second address is never deleted); the insert-only backfill then
rebuilds it from the current legacy value, in the same transaction. It fails closed if the gate was not run in the same
session. The last gate run must show 0 / 0; a user it still flags failed a guard and needs a human decision. The guards
protect edited addresses and multi-address books, **not** a row the new application created and nobody touched
(indistinguishable from migration output), which is why the "new application has never run" condition is mandatory.

**After launch** (customers have used the new address book): do **not** run these scripts and do not write any
reconciliation SQL. Reconcile affected customers one by one with support (compare `Address` and `User.address`; the
customer's own latest intent decides). Order snapshots are never affected.

#### Why not zero-downtime

The alternative that allows overlapping instances is a reviewed schema change (a marker so only never-edited migrated rows
can be refreshed, plus a way to stop old writers meanwhile). That is a larger, riskier change than a short write freeze
for a forward-only, additive feature, and Phase 4D.1 was scoped to avoid schema changes. If the freeze is unacceptable,
raise it as a separate task.

## 4. Verifying the migration with real Prisma, in your environment

The review sandbox could not download the Prisma schema engine, so `prisma migrate` was **not** run there. The migration
was verified by applying the SQL to a real PostgreSQL 16 (see the test results in `CHECKPOINT_PHASE4D.md`). On a machine
with internet access, run this against a disposable database (never production):

```bash
createdb nexora_verify
export DATABASE_URL=postgresql://USER:PASS@localhost:5432/nexora_verify
npx prisma migrate deploy        # applies all 16 migrations; prints the backfill NOTICE
npx prisma migrate status        # expect: "Database schema is up to date!"
npx prisma generate              # expect: no change in lib/generated/prisma
git diff --exit-code lib/generated
# Schema vs database. Expect an empty diff for tables, columns and indexes (exit code 0):
npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code
```

If `migrate diff` mentions the partial index or the CHECK constraints, that is Prisma not modelling them: keep them (they
are intentional) and never accept a generated `DROP` for them. Then run the integration tests with
`TEST_DATABASE_URL=$DATABASE_URL npm test`.

## 5. Rollback

The policy is forward-only and this migration is purely additive. The schema rollback is `DROP TABLE "Address";` after
deploying the previous application version. `User.address` was never changed by the migration.

Addresses created or edited after the migration exist only in `Address`, and the previous application version reads
`User.address`. If that matters, copy each default address back first (this was run against the migrated test data):

```sql
UPDATE "User" u
SET "address" = t."legacy"::json
FROM (
  SELECT a."userId",
         jsonb_strip_nulls(jsonb_build_object(
           'fullName', a."fullName", 'address', a."address", 'city', a."city", 'postalCode', a."postalCode",
           'country', a."country", 'phone', a."phone", 'latitude', a."latitude", 'longitude', a."longitude",
           'formattedAddress', a."formattedAddress", 'placeId', a."placeId")) AS "legacy"
  FROM "Address" a WHERE a."isDefault"
) t
WHERE u."id" = t."userId";
```

After such a rollback the legacy column is authoritative again, so the Phase 4D.1 rollout order applies to any later
roll-forward. Because `20261128090000_add_address_book` stays recorded as applied, re-running it is not possible; a
roll-forward after a rollback needs its own reviewed migration or procedure and is not covered here.

## 6. Security and ownership

- Every address Server Action authenticates first and takes the owner id **only** from the server session
  (`auth()`); a `userId` in the submitted form is never read.
- Address ids are validated as UUIDs, then used only together with the session user id, so another customer's id
  matches no row and gets the same generic "We couldn't find that address." as a nonexistent one (no existence oracle).
- All fields are validated with Zod; invalid coordinates never become a pin; results are curated messages, never database
  errors or stack traces; failures are logged by `reportServerError` (event, user id, error class) without address contents.
- Every mutation runs in one transaction that first locks the owner's `User` row (`SELECT ... FOR UPDATE`), so concurrent
  requests for one customer are serialized; the partial unique index is the database-level backstop. A test proves that
  removing the lock breaks the parallel tests.
- A customer can save at most 10 addresses (`MAX_ADDRESSES_PER_USER`), an abuse guard, checked inside the lock.
- Successful mutations revalidate `/account/addresses`, `/account/profile` and `/checkout`.

## 7. Default-address rules

- The first address is the default automatically; a later address becomes default only if the customer chooses.
- `setDefault` clears the old default and sets the new one in one locked transaction; there is never more than one.
- Deleting the default promotes the most recently updated remaining address (smallest id on a tie).
- Deleting the last address leaves no default **and clears the legacy `User.address` copy**, otherwise the fallback would
  resurrect an address the customer just deleted.
- Any mutation repairs a corrupt "addresses but no default" state.

## 8. Map pin preservation

A saved pin is only true for the street and city it was confirmed against (`lib/addresses/location.ts`):

1. a valid pin supplied with the form (confirmed, or round-tripped) is stored;
2. street or city changed with no valid pin supplied: the pin and its metadata are cleared;
3. text unchanged: no map fields in the form (the profile) keeps the stored pin; map fields sent empty removes it;
   map fields sent but invalid are ignored and never erase a good pin.

Case and spacing edits do not count as a change. Coordinates are never inferred.

## 9. Profile and checkout

- The profile keeps the name on the user and edits the **default** address in place (repeated saves never duplicate it;
  the pin is kept while street and city are unchanged; the label is untouched).
- The profile reads `getSavedAddress`: the default address, or if the customer has no address rows, the legacy
  `User.address` if valid. An invalid default row yields no pre-fill and does not fall back to stale legacy data.
- Checkout reads `getCheckoutAddressState` (Phase 4E, section 11): all of the customer's own addresses with the default
  selected, and the same legacy fallback only for a customer with **no** address rows.
- Checkout never writes to the address book or the legacy column on its own. Saving a checkout address is an explicit,
  opt-in action (section 11).

## 10. Known limitations

- The profile form is still uncontrolled (`defaultValue` under `<form action>`), so a failed profile save can still reset
  what was typed. The address form and checkout do not have this problem. Out of scope here.
- Checkout address selection, the explicit save and delivery notes were delivered in Phase 4E (section 11, with its own limitations).
- Postal code and country rules are unchanged (see `docs/checkout-address-fields.md`).
- The 10-address cap is a guard, not a product requirement; change `MAX_ADDRESSES_PER_USER` and the translated message together.
- Not zero-downtime for writes: this release must be deployed with the Phase 4C application stopped (section 3, "Safe rollout").
- Not verified in a browser: the Address Book UI (layout, RTL, focus behavior, the map picker inside the form).

## 11. Checkout: saved-address selection, explicit save and delivery notes (Phase 4E)

Phase 4E uses the Address Book as it is: `listAddresses`, `getSavedAddress`, `AddressView`, the mapping and location rules
and the per-customer lock are reused. The Address Book, the Phase 4D/4D.1 migrations and the rollout scripts are unchanged.
**No migration was needed** (delivery notes live in the existing order snapshot JSON).

### What the customer sees

- A customer with saved addresses sees them as a radio list, **the default selected first**, plus "Use a new address".
  The list is loaded on the server for the signed-in customer only (`getCheckoutAddressState`, scoped by the session user id).
- Choosing an address fills name, street, city, postal code, country and phone **and its map pin, together**. An address
  without a pin fills the form with no pin. Delivery notes and the payment method are the customer's own order choices and
  are kept when the address changes.
- The customer can edit any field for this order. The form then says the change applies to this order only. **The saved
  address is not touched.** Choosing another address (or back) discards in-form edits and resets to the saved record.
- A customer with **no** address rows keeps the previous behavior: the valid legacy `User.address` pre-fills, nothing is
  selected. A customer who has any address row never sees stale legacy data (even when they later delete addresses; the
  legacy copy is cleared when the last one is deleted, section 7).

### Map pin and address stay together

`LocationPicker` is re-created (a new React key and a new seed pin) on **every** selection change. So its confirmed pin, the
text snapshot the pin is tied to, undo history and any in-flight forward or reverse geocoding belong to the address now in
the form and cannot leak into the next one. All Phase 4B/4C rules are untouched: a pin is tied to the street and city it
was confirmed for, editing either invalidates it, a failed lookup keeps the previous pin, and only a pin confirmed for the
current text is submitted (`docs/google-maps-setup.md` section 5.4).

### Explicit "Save this address to my address book"

- **Opt-in, never pre-checked, reset on every selection change.** Only the literal form value `saveAddress=true` (sent by
  the checked box) opts in. A customer who does not opt in has their address book left exactly as it was.
- The box is offered only when it would add something: not when the form is an unmodified saved address or the same address
  as one already saved.
- **Decision: saving always creates a new address; it never updates the selected one.** An edited address could be a gift
  recipient or a one-off, so silently rewriting "Home" would be the surprising, destructive outcome. Creating a new row is
  non-destructive and reversible (the customer can delete it). To change a saved address (its text, phone or pin) the
  customer uses the Address Book.
- **Duplicates are prevented** by `saveAddressIfNew`, under the same per-customer lock as every address mutation. The same
  address means the same name, street, city, postal code and country after case, spacing and Unicode-form differences
  (`lib/addresses/content.ts`). Phone and pin are deliberately **not** part of the identity: the same place with another
  phone or a nudged pin is "already saved", and nothing is written. The duplicate check runs before the limit check.
- **The limit holds**: at 10 addresses a new address is not saved (outcome `limit`). The default is never changed by a
  save; the first address a customer ever saves becomes the default through the existing first-address rule.
- The pin is saved only when a valid in-area pin was submitted with the address. Delivery notes are never saved to an address.
- **The save happens after the order is committed and cannot affect it.** It is caught, logged without address contents,
  and reported as one of four outcomes (`saved`, `exists`, `limit`, `failed`). A failure never blocks, changes or rolls
  back the order or its snapshot. On the cash-on-delivery path the customer lands on the order page with a short localized
  notice (`?addressSave=<outcome>`, a closed set, display-only).
- **The save is bound to the order the request resolved to (Phase 4F).** A repeated checkout key makes `createOrder` return
  the order that already exists, whose address snapshot is immutable and may differ from what this request submitted (the
  response was lost, then the form was edited). Phase 4E saved the *submitted* address, which could therefore save an
  address the order does not have (reproduced and fixed in Phase 4F, `CHECKPOINT_PHASE4F.md`). Now
  `saveCheckoutAddressForOrder` reads the committed snapshot back (scoped to the signed-in customer) and:
  1. saves nothing, with outcome `differs`, unless the submitted address is **field for field** the committed one (name,
     street, city, postal code, country, phone and every pin field; delivery notes are ignored; strict, unlike the
     forgiving duplicate rule);
  2. otherwise saves **from the committed snapshot**, so a saved address can never differ from the order it was saved for.
  A genuine retry of the same checkout can therefore still complete a save (an interrupted or failed one, or an earlier
  request that did not opt in), and a second save of the same address reports `exists`. This covers a normal replay, the
  concurrent-duplicate race, and a retry after a failed Paymob initialization. `createOrder` itself is unchanged, so
  idempotency, stock and payment behavior are exactly as before.
- With the save box **off**, a replay with a different address changes nothing: the customer is taken to the original order,
  which keeps its original address (no notice is shown in that case).

### Delivery notes

- An optional textarea, separate from the street field, for apartment, floor, entrance and courier instructions, with a
  visible help text and a 300-character limit enforced by the browser **and** by the server (`deliveryNotesSchema`).
- Blank means none (the key is absent from the snapshot, never an empty string). Line breaks are normalized and the text is
  trimmed before the length check. Arabic, English and mixed text are accepted; control characters and bidirectional
  override characters (which can make text display as something it is not) are rejected.
- Notes are order-level: stored only inside the immutable `Order.shippingAddress` JSON next to the rest of the address, never
  in the `Address` table, never sent to Paymob, never used by pricing. The customer order page and the admin order page show
  them as escaped text that keeps line breaks. Historical orders without notes render as before.
- They survive validation failures: the echoed values include them, and an over-long note comes back whole so it can be shortened.

### Security boundaries

- The user id comes only from the session. A submitted `savedAddressId` is a claim: it is validated as a UUID and looked
  up **scoped to the signed-in customer** (`getAddress`). A malformed, nonexistent or another customer's id all get the same
  generic "We couldn't find that address." and no order is created. The id never supplies address contents.
- The order snapshot is the **validated submitted form** (edits included), not a relation to an `Address` row, so later address
  edits or deletions never change a historical order.
- Hidden inputs prove nothing: every field, the pin and the notes are re-validated on the server. Pricing, shipping, stock,
  coupons, idempotency (the stable checkout key) and payment handling are untouched.
- The browser receives `AddressView` only: no user id, no timestamps.

### Limitations

- **Not verified in a browser.** Selection, pin switching and the notice are verified by pure state tests, a server render of
  the real form, structural guards and PostgreSQL tests of the real server action. No real browser, click, hydration or Google
  Maps geocoding was run.
- The save-outcome notice (`saved`, `exists`, `limit`, `failed`, `differs`) appears only when the customer is redirected to the
  order page. On a **successful Paymob initialization** the customer is redirected to the hosted checkout instead, so the
  address is still saved (or refused) but no notice is shown. If Paymob initialization **fails**, nothing is saved and the
  customer sees the checkout error; a retry with the same checkout key resolves to the same order and, when the order has no
  usable provider checkout URL, lands on the order page, where the notice is shown (verified with the real action and a
  simulated provider). Payment-provider behavior was deliberately not changed to improve this.
- If the selected address was deleted in another tab, the order is refused with the generic message until the page is reloaded.
- A save from checkout cannot change an existing address's phone or pin, and cannot attach a label.
- Switching addresses discards edits made to the previous selection (by design: it resets to the saved record).
- A saved address's pin is only sent when it is still valid for the current text; a saved address whose stored pin is outside the
  delivery box cannot exist (the database rejects it).

### Phase 4F closure: integration verified, and free-text notes are untrusted data

- Verified together against a real PostgreSQL with the real server code (`tests/integration/checkout-journeys-db.test.ts`,
  `checkout-replay-db.test.ts`): a legacy customer's first explicit save and the end of any legacy fallback; the default
  preselected and every order in an A, B, C, A switching sequence carrying exactly the address and pin of the choice at that
  moment; an edited pinned address submitted without its (withheld) pin; historical snapshots unchanged after the saved
  address is edited, re-pinned, re-defaulted or deleted; ownership on every server operation; the limit and the single
  default across save, switch and delete; delivery notes absent from totals, stock, payment, notifications and every table
  except the order snapshot; Paymob never receiving the notes or a changed amount.
- "No stale geocoding result after switching" is verified on the real picker session (`tests/checkout-address-switching.test.ts`):
  a lookup in flight for the previous address resolves into nothing once its picker is cancelled, which is what unmounting
  it (the 4E re-key) does. That the browser really unmounts and cancels is pinned by structural tests only.
- **Delivery notes are customer-written free text.** Any future feature that reads them (for example Nexora Intelligence) must
  treat them as untrusted data, never as instructions, and as personal data (`docs/nexora-intelligence.md` section 7.5 already
  lists order notes as an injection surface). Today the notes are only escaped text on the two order pages.
- The rollout procedure of section 3 was rehearsed end to end on a populated disposable database (see
  `CHECKPOINT_PHASE4F.md`); neither the scripts nor the migrations changed.
