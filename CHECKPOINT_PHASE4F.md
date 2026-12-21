# Phase 4F checkpoint: checkout, address and maps integration closure

Base: the delivered `Nexora_PHASE4E_checkpoint.zip`. The Phase 4D, 4D.1, AI-0 and 4E archives were only read, never rewritten.
This closes Commerce Phase 4. **Phase 5 and every Nexora Intelligence phase were not started.** Behavior is documented in
`docs/address-book.md` (sections 11 and "Phase 4F closure"), `docs/google-maps-setup.md` 5.4a, `docs/release-readiness.md`
("Phase 4 production readiness") and `docs/roadmap.md`.

## Result

- **One real bug found, reproduced and fixed** (section "Idempotency investigation"): the Phase 4E explicit address save could
  store an address the order does not have when a checkout key was replayed with an edited address. The save is now bound to
  the order's committed snapshot. No schema change, no change to order creation, idempotency, stock or Paymob code.
- The rest of the integration audit (Maps loader and CSP, picker, checkout reducer, Address Book ownership, rollout and recovery,
  multi-address selection, delivery notes, COD and Paymob paths) found **no other defect**; it is now covered by whole-journey
  tests instead of per-feature tests only.
- Phase 4F is marked complete in `docs/roadmap.md`. Full browser QA stays deferred to Phase 9, with the exact checklist written down.

## Exact files changed

### Product code (6 files, targeted; no refactor)

| File | Change |
| --- | --- |
| `lib/addresses/checkout-save.ts` | new `saveCheckoutAddressForOrder` (reads the committed snapshot scoped to the signed-in customer, saves only on an exact match, saves from the snapshot); `differs` added to the closed outcome set |
| `lib/addresses/content.ts` | new pure `sameCommittedAddress` (strict field-for-field rule; delivery notes ignored) |
| `lib/actions/order.actions.ts` | the post-order save calls `saveCheckoutAddressForOrder(userId, result.id, address)`; the now-unused `readLocationFields` import removed. `startPaymobAttempt`, `createOrder`, `retryPaymobPaymentAction` are byte-identical (a guard pins their SHA-256) |
| `app/(root)/order/[id]/page.tsx`, `lib/i18n-dictionaries/en.ts`, `ar.ts` | notice for the new `differs` outcome, one string in each language |

### Tests (4 added, 2 extended)

| File | Tests |
| --- | --- |
| `tests/integration/checkout-replay-db.test.ts` (new) | 16 PostgreSQL tests: the reported scenario, legitimate saves, Paymob failure and retry, concurrency, unchanged idempotency |
| `tests/integration/checkout-journeys-db.test.ts` (new) | 9 PostgreSQL whole-journey tests |
| `tests/checkout-address-switching.test.ts` (new) | 7 tests on the real picker session: no stale geocoding after switching |
| `tests/checkout-replay-guards.test.ts` (new) | 15 unit and static guards, including documentation guards |
| `tests/checkout-4e-guards.test.ts`, `tests/checkout-saved-addresses.test.ts` | updated for the renamed function and the module's new read-only order access; one translation key added to the list |

### Documentation (4)

`docs/address-book.md`, `docs/google-maps-setup.md`, `docs/roadmap.md`, `docs/release-readiness.md`, plus this file.

### Untouched (verified by diff against the Phase 4E archive)

`prisma/` (schema and all 16 migrations), `scripts/` (the 4D.1 rollout and recovery scripts), `lib/payments/`, `lib/commerce/`,
`lib/maps/`, `lib/checkout/`, `components/checkout/` (the picker, the form), `lib/generated/`, `app/api/`, `auth.ts`,
`package.json`, `package-lock.json`, `README.md`, `docs/architecture.md`, the AI-0 documents and every earlier checkpoint report.
Existing tests were extended or updated for legitimate changes only; no assertion was weakened.

## Idempotency investigation

**Is it reproducible? Yes.** `createOrder` returns the existing order for a repeated checkout key (three places: the initial
lookup, the in-transaction check, and the unique-violation/serialization retry). `placeOrderAction` then ran
`saveCheckoutAddress(submitted address)` regardless. Reproduction, with the real `placeOrderAction`, PostgreSQL, and COD:
first request commits an order for address A; a second request with the same key carries address B and `saveAddress=true`.
On the unfixed Phase 4E code the order stayed A (correct) but **B was saved to the address book**. Further failures of the same
class on the unfixed code (all in `tests/integration/checkout-replay-db.test.ts`):

| Scenario run against the unfixed code | Result |
| --- | --- |
| same key, different address, save on | **FAILED**: address B saved |
| same key, same street but a different pin or phone, save on | **FAILED**: saved a row differing from the order |
| Paymob initialization fails, retry with a different address, save on | **FAILED**: saved the changed address |
| four concurrent requests, two different addresses, one key | **FAILED**: the address that lost the race was saved |

(One further failure and a cleanup error in that first run were faults in my test harness, not in the product: the fake provider
reused one payment id and redirected orders were not cleaned up. Both were fixed in the test.)

**Why it happens.** The save used the submitted form, not the committed order, and nothing distinguishes a creation from a replay.

**Resolution (deterministic, no migration).** After the order exists, `saveCheckoutAddressForOrder` reads the order's
`shippingAddress` back from the database (scoped to the signed-in customer) and:

1. saves nothing (outcome `differs`, with a localized notice on the order page) unless the submitted address is **exactly**
   the committed one: name, street, city, postal code, country, phone and every pin field; delivery notes are ignored;
2. otherwise saves **from the committed snapshot** (pin included), so a saved address can never differ from its order.

Choices and why: the equality is strict (unlike the forgiving duplicate rule) because it answers "is this request asking to save
this order's address"; comparing against the database instead of threading a created/replayed flag out of `createOrder` keeps the
idempotency, stock and payment code byte-identical and also covers the concurrent race, where a request cannot know whether it won.

**Checked after the fix** (16 tests, all pass):

| Required case | Result |
| --- | --- |
| same key, same address, save on | saved once; the replay reports `exists`; one order, one saved address |
| same key, different address, save on | nothing saved, outcome `differs`, order snapshot still A, address book byte-identical |
| same key, different address, save off | no change anywhere; no notice |
| interrupted save, then retry | the order without its address is completed by the retry (`saved`); a really failed save (database rejects the row) is completed by the retry once the cause is gone |
| Paymob initialization failure, then retry | the failed attempt saves nothing; the retry resolves to the same order and the same single payment row (amount unchanged) and saves the matching address; a retry with a different address saves nothing |
| concurrent duplicates | six simultaneous identical submissions: one order, one stock deduction, one payment, exactly one new address; four rounds of two different addresses at once: only the committed address is ever saved, exactly once |
| plus | a pin-only or phone-only difference saves nothing; notes alone never make a replay "different"; another customer's replay of the key never resolves to someone else's order |

Mutation checks (each protection broken, tests re-run, then the files restored and compared byte for byte): removing the equality
check, saving the submitted address instead of the committed one, bypassing the binding in the action, and making the picker's
`cancel()` a no-op each made the relevant tests fail.

## Integration test results

Environment: PostgreSQL 16.15, Node 22, fresh database with all 16 migrations applied with `psql`.

| Check | Result |
| --- | --- |
| `npm test` against PostgreSQL | exit 0: **1000 tests, 1000 pass, 0 fail, 0 skipped** (Phase 4E: 953). The first run had 999/1000: one failure in `tests/rate-limit.test.ts` ("keeps blocking for blockMs..."), a pre-existing timing test with a 1 ms counting window that fails when two calls land more than 1 ms apart under load. It passed 5 of 5 in isolation, neither the module nor the test changed, and the second full run passed completely. I did not modify it |
| `npm test` without a database | exit 0: **775 tests, 769 pass, 0 fail, 6 skipped** (Phase 4E: 753 / 747 / 0 / 6) |
| `npx tsc --noEmit` | exit 0 |
| `npx eslint` | exit 0, no warnings |
| `npx prisma validate` | valid |
| `npx prisma generate` (engine path pre-set) | exit 0; generated client identical to the committed one |
| `next build` | exit 0 (run from a copy with a real `node_modules`, because Turbopack rejects a symlinked one) |
| `npm audit` | 9 vulnerabilities (4 moderate, 4 high, 1 critical), **identical to the Phase 4E checkpoint**; `package.json` and the lockfile are byte-identical. High/critical packages: `@prisma/config`, `cross-spawn`, `effect`, `mysql2`, `prisma` (transitive; no dependency was added or changed) |

New tests: 47 (16 replay, 9 journeys, 7 switching, 15 guards).

Whole-journey coverage (`checkout-journeys-db.test.ts`, real server code, no browser): legacy-only customer pre-fills, saves
explicitly as the first (default) address and is never sent back to a stale legacy value; default preselected and an A, B, C, A
switching sequence where every order carries exactly the address and pin of that choice (an address without a pin yields an
order without coordinates); an edited pinned address submitted with its pin withheld gives an order with no pin and leaves the saved
row alone; explicit save of an edited address stores only the pin submitted with it as a new non-default row; historical
snapshots stay identical after the address is edited, re-pinned, re-defaulted and deleted; an earlier-phase snapshot without notes or
pin still parses; a foreign address id is not found by get, update, delete, set-default, checkout state or checkout use, and
nothing changes; the limit refuses a save, a delete frees a slot, the default is never moved by saving and exactly one default
always remains; delivery notes never change totals, shipping, stock, payment amount or status, and appear in no table except the order
snapshot (the address book, user, payments, items, payment events and admin notifications were searched).

Maps: the real picker session driven through the switch lifecycle (a reverse or forward lookup in flight, the picker
cancelled as unmounting does, the late result resolved) produces no suggestion, no marker move and no pin; A, B, C, A leaves each
active session holding only its own address's pin; the 4B rules (a pin is tied to its street and city, editing either withholds it)
hold for the newly selected address. Maps loader and CSP were re-audited (`lib/maps/google-maps-loader.ts`,
`lib/security-headers.ts`, their existing tests): the Maps origins are named constants, nothing is widened, nonce-based; the
Paymob redirect is a server-action `redirect()`, which `form-action 'self'` does not affect. Nothing needed changing.

## Migration verification

**The Prisma schema engine could not be used.** `binaries.prisma.sh` is unreachable from this environment (the npm registry is
reachable). `prisma migrate status`, `prisma migrate deploy` and `prisma migrate diff` each failed at the engine download
(attempted just now, no override). `prisma validate` and `prisma generate` do run (with the engine path pre-set). A
`@prisma/schema-engine-wasm` package exists, but it is not what this Prisma version's CLI uses, so it was not used and nothing
below claims equivalence.

What was tested instead, with `psql` against disposable databases only (never anything resembling production):

| Test | Result |
| --- | --- |
| Full history on a fresh database | all 16 migrations applied in order without error |
| Migration immutability | every `migration.sql` checksum is identical to the Phase 4D.1, AI-0 and Phase 4E archives (so Prisma's recorded checksums stay valid); `migration_lock.toml` is `postgresql` |
| Schema versus database | a catalog comparison of `schema.prisma` against the migrated database: 20 tables, 210 columns (types, nullability, `@db.Uuid`, `VarChar(n)`, `Decimal(p,s)`), 13 enums with value order, 65 indexes and unique keys: **0 discrepancies**, no extra tables. This is an approximation of `migrate diff`: it does not compare defaults, foreign-key actions or CHECK constraints |
| Full rollout rehearsal on a populated database | 15 pre-4D migrations; six customers seeded as Phase 4C wrote them (one rewritten twice before the drain, one with a map pin, one unmigratable, one without legacy data) and a delivered order; the documented drain cross-check query; the 4D migration (its notice found 5 legacy objects and migrated 4, leaving the unmigratable one in `User.address`); the documented gate returned 0 / 0 (the latest pre-drain value was the migrated one); a straggler write after the migration made the gate report 1 stale address; the recovery block **extracted verbatim from `docs/address-book.md`** repaired exactly that customer, left every other customer's row ids unchanged, and the gate returned to 0 / 0; the historical order was untouched |
| The real Phase 4 code on those customers | `getCheckoutAddressState` returned the migrated address and pin, the repaired straggler, no addresses and no pre-fill for the unmigratable and empty customers; an explicit save created a non-default row and a repeated save reported `exists` |
| 4D.1 scripts | unchanged, and their PostgreSQL tests pass in the full suite |

Not verified: `prisma migrate deploy` and `migrate status` against a real database, `migrate diff`, anything on a managed or
pooled production database, and the drain itself (an operational step: the platform's instance list is the authority).

## Payment-boundary verification

Verified with the real `placeOrderAction`, the real Paymob provider code and a recording replacement for the network call:

- The payload sent to Paymob contains no delivery notes (a distinctive note was searched for in the request body, and the
  key name is absent) and the amount sent equals the server-computed order total (175 EGP = 17500 piastres); the payment row is
  `PENDING` with the same amount; saving an address changes neither.
- A failed initialization leaves the order `PENDING` with one `FAILED` payment; the retry with the same key creates no second
  order or payment and the payment amount is unchanged.
- Order creation, stock deduction (once), checkout key handling and `startPaymobAttempt` are byte-identical to Phase 4E (a
  SHA-256 guard pins them); no payment, pricing, cart or inventory module references delivery notes or the saving code; the Paymob
  customer payload is built from explicitly named fields, never a spread of the address snapshot.
- **The save-outcome notice limitation, stated accurately:** on a *successful* Paymob initialization the customer is redirected
  to the hosted checkout, so no notice is shown (the address is still saved or refused; verified). If initialization *fails*,
  nothing is saved and the customer sees the checkout error; a retry with the same key lands on the order page when the order
  has no usable provider URL, and the notice is shown there (verified). Provider behavior was deliberately not altered to improve this.

## Delivery notes (integration review)

Validated on the server (300 characters, normalization of line breaks and blanks, Arabic and English, control and
bidirectional-override characters rejected), stored only in the order snapshot, never in `Address`, never sent to Paymob, shown
as escaped text on the customer and admin order pages, absent from every other table including admin notifications, and
irrelevant to totals, shipping, stock and payment. Historical orders without notes remain valid. **As free text they are untrusted
data and personal data for any future AI feature**; this is recorded in `docs/address-book.md` and `docs/roadmap.md` and matches
the existing AI-0 position (`docs/nexora-intelligence.md` 7.5), so the AI-0 documents needed no change.

## Browser verification limitations

**No real browser was used and none is claimed.** Verified instead: pure state, the real picker session with a fake geocoder,
server renders of the real form (4E), structural wiring guards, and PostgreSQL tests of the real server action. Not verified:
interactive switching, focus management after a failed submit, a live Google Maps key and real geocoding, the CSP in a running
production build, the visual and real RTL layout, touch use, and the two-tab stale-selection case. The exact list for Phase 9
is in `docs/release-readiness.md` ("Phase 4 production readiness", seven numbered checks).

## Remaining production-readiness requirements

1. Run `prisma migrate status`, `migrate deploy` and `migrate diff` on a machine that can download the engine, then the documented rollout
   (`docs/address-book.md` section 3) on a staging copy before production.
2. Phase 9 browser QA (the seven checks above), including Arabic and English and a live Maps key.
3. A real Paymob sandbox payment, including the callback and a failed-initialization retry (Phase 5 scope; untouched here).
4. A shared rate-limit store if more than one instance runs; `tests/rate-limit.test.ts` has a 1 ms window that is timing-sensitive
   under load and should be hardened when that module is next worked on.
5. The earlier deferred items still stand (for example the uncontrolled profile form, Paymob's Arabic country spelling for Phase 5,
   and `npm audit` findings, which are unchanged since Phase 4E).

## Confirmation

Phase 5 (Paymob) was **not** started and its code is byte-identical; no Nexora Intelligence code was added; no dependency was added;
no migration or schema change was made; the Phase 4D and 4D.1 migrations and rollout and recovery scripts were not modified; the
completed AI-0 decisions were not changed.
