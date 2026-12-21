# Phase 4E checkpoint: multi-address checkout, explicit address saving, delivery notes

Base: the delivered AI-0 checkpoint (`Nexora_AI0_PLANNING_checkpoint.zip`), which includes Phase 4D, Phase 4D.1 and the AI-0
documentation. Those three archives were only read, never rewritten. Behavior, decisions and limits are documented in
`docs/address-book.md` section 11 (the canonical description), `docs/google-maps-setup.md` section 5.4a and `docs/roadmap.md`.
**Phase 4F and Phase 5 were not started. No AI functionality was implemented.**

## Result

- A customer with saved addresses sees them at checkout with **the default preselected**, can choose another or "Use a new
  address", and choosing fills the form **and its map pin together**. Editing for the current order never touches the saved
  address.
- **Explicit save is opt-in** (an unchecked box, only offered when it would add something). **Decision: saving creates a
  new address and never updates the selected one**; exact duplicates are refused under the per-customer lock; the 10-address
  limit and the default-address rules are intact; a save failure cannot affect the order.
- A dedicated optional **delivery-notes** field (300 characters, Arabic and English) is stored only in the immutable
  `Order.shippingAddress` snapshot and shown on the customer and admin order pages. **No migration.**
- A submitted saved-address id is verified against the signed-in customer on the server; foreign, malformed and unknown ids all
  get the same generic "We couldn't find that address." and no order is created.

## Exact files changed

### New (8)

| File | Purpose |
| --- | --- |
| `lib/addresses/content.ts` | Pure address identity (name, street, city, postal code, country after case/space/Unicode normalization, collision-proof key) and `findDuplicateAddress`. One definition used by the server (authoritative) and the form (advisory) |
| `lib/addresses/checkout-save.ts` | `server-only`. `saveCheckoutAddress`: validates the order address for the book, calls `saveAddressIfNew`, never throws, returns one of `saved` / `exists` / `limit` / `failed` |
| `lib/checkout/saved-addresses.ts` | Pure selection helpers: `pickInitialAddress`, `addressViewValues`, `locationOfAddress`, `addressViewToShipping`, `isEditedFromSaved`, `canOfferSave`, `NEW_ADDRESS_VALUES` |
| `components/checkout/saved-address-picker.tsx` | Client radio group: saved addresses (default badge, pin indicator) plus "Use a new address"; reports the choice, calls no action |
| `tests/checkout-saved-addresses.test.ts` | 29 pure unit tests |
| `tests/checkout-4e-guards.test.ts` | 23 static security/wiring guards |
| `tests/checkout-form-render.test.ts` | 11 server-render tests of the real `CheckoutForm` |
| `tests/integration/checkout-addresses-db.test.ts` | 36 PostgreSQL tests driving the real `placeOrderAction` |

### Modified (17)

| File | Change |
| --- | --- |
| `lib/validators.ts` | `deliveryNotesSchema` + `DELIVERY_NOTES_MAX_LENGTH`; optional `deliveryNotes` added to `shippingAddressSchema` (so `checkoutSchema`, the snapshot type and every snapshot parse carry it; historical snapshots still parse) |
| `lib/addresses/address-book.ts` | + `getAddress` (owner-scoped read), `saveAddressIfNew` (locked, never updates, duplicate check before limit, default only for a first address), `getCheckoutAddressState` (own addresses, default selected, legacy fallback only with zero rows) |
| `lib/actions/order.actions.ts` | reads `deliveryNotes`; verifies a submitted `savedAddressId` before the order; after the order commits and only for `saveAddress=true`, runs the save, revalidates the address pages, redirects with `?addressSave=<outcome>` (COD path). Order creation, totals, idempotency key, stock and Paymob code are unchanged |
| `lib/checkout/form-state.ts` | `deliveryNotes` is an echoed text field (last in focus order); new `applyAddress` action replaces the six address fields at once; echo bound 300 to 400 so an over-long note comes back whole |
| `components/checkout/checkout-form.tsx` | selection state, picker re-created via `key` on every selection change, hidden `savedAddressId`, delivery-notes textarea, opt-in save checkbox |
| `app/(root)/checkout/page.tsx` | loads `getCheckoutAddressState` in parallel with the cart summary |
| `app/(root)/order/[id]/page.tsx` | shows delivery notes; shows the save-outcome notice from a closed set |
| `app/(root)/admin/orders/[id]/page.tsx` | shows delivery notes |
| `lib/i18n-dictionaries/en.ts`, `ar.ts` | 17 new keys each (interface text, outcome notices, two server validation messages) |
| `docs/address-book.md` | section 9 corrected; new section 11 (behavior, decisions, security boundaries, limitations); limitation bullet updated |
| `docs/google-maps-setup.md` | delivery-notes statement updated; new section 5.4a on switching addresses |
| `docs/checkout-address-fields.md` | pointer to the delivery-notes field |
| `docs/roadmap.md` | Phase 4E marked complete; readiness note for notes as untrusted free text |
| `tests/address-book-guards.test.ts`, `tests/checkout-form-reliability.test.ts`, `tests/checkout-form-state.test.ts` | existing structural guards updated for the legitimate additions (see below) |

Plus this file, `CHECKPOINT_PHASE4E.md`.

Existing tests changed, and why: the address-book guard now lists three more exported operations and six locking mutations;
the checkout reader guard follows the page to `getCheckoutAddressState` (which still calls `getSavedAddress` only for zero rows);
the reliability guard allows one more reducer action, `applyAddress`, and asserts it is dispatched only from the customer's own
`chooseAddress` handler; one failure-helper count rose from four to five (the ownership failure); the form-state fixtures gained
`deliveryNotes`. No assertion was weakened: each was tightened or extended.

### Deliberately untouched (verified by diff against the AI-0 archive)

`prisma/` (schema and all migrations, including `20261128090000_add_address_book`), `scripts/` (the 4D.1 rollout and recovery
scripts), `lib/payments/` (Paymob), `lib/commerce/` (pricing, shipping, money), `lib/generated/`, `app/api/`, `auth.ts`,
`package.json`, `package-lock.json`, `README.md`, `docs/architecture.md`, `docs/release-readiness.md`, all AI-0 documents
(`docs/nexora-intelligence*.md`, `CHECKPOINT_AI0.md`), `CHECKPOINT_PHASE4D.md`, `CHECKPOINT_PHASE4D1.md`. No dependency added.

## Implementation details

- **Selection and pin.** The server sends `AddressView[]` (no user id, no timestamps). Choosing dispatches `applyAddress` (six
  fields in one step, notes and payment untouched), sets the selected id, bumps a picker epoch and seeds the picker with that
  address's own pin. `LocationPicker` is re-created through its `key`, so its confirmed pin, text snapshot, undo history and any
  in-flight geocoding belong to the address now in the form. All 4B/4C rules are unchanged and still apply to the new selection.
- **Ownership.** `userId` comes only from `auth()`. A non-blank `savedAddressId` is parsed as a UUID and loaded with
  `findFirst({ id, userId })`; no row means the generic failure through the existing failure helper (values and notes echoed, nothing
  created). The record is never used as the order address: the snapshot is `shippingAddressSchema.parse` of the validated form.
- **Explicit save.** `saveAddressIfNew` runs under `withUserLock`: a duplicate (identity above) returns `exists` before the limit
  check; otherwise `LIMIT_REACHED` at 10; otherwise a non-default row, default only if the customer had no address. The pin is saved
  only when valid. It runs after `createOrder` succeeded, so a failure cannot undo or alter the order.
- **Why create, not update.** An edited address may be for someone else or for one delivery; overwriting "Home" would be the
  surprising, destructive outcome, while a new row is reversible. Phone-only or pin-only differences count as "already saved".
- **Delivery notes.** Normalization (CRLF to LF, trim, blank to absent) happens before the length check, so what is validated is
  what is stored. Control and bidi-override characters are rejected. Not sent to Paymob, pricing or the `Address` table.

## Tests and actual results

Environment: PostgreSQL 16.15, Node 22, a fresh database with all 16 migrations applied with `psql`.

| Check | Result |
| --- | --- |
| `npm test` against PostgreSQL (`TEST_DATABASE_URL`) | exit 0: **953 tests, 953 pass, 0 fail, 0 skipped** (AI-0 baseline 854) |
| `npm test` without a database | exit 0: **753 tests, 747 pass, 0 fail, 6 skipped** (baseline 690 / 684 / 0 / 6) |
| `npx tsc --noEmit` | exit 0 |
| `npx eslint` | exit 0, no warnings |
| `npx prisma validate` | valid |
| `npx prisma generate` (engine path pre-set) | exit 0; generated client identical to the committed one |
| `next build` | exit 0 (`/checkout`, `/order/[id]`, `/admin/orders/[id]` built). Run from a copy with a real `node_modules` because Turbopack rejects a symlinked one |
| `npm audit` | 9 vulnerabilities (4 moderate, 4 high, 1 critical: `cross-spawn`). `package.json` and the lockfile are byte-identical to the base, which audited at 8 earlier in this project: the new critical advisory comes from the advisory database changing over time, not from this phase |

New tests (99): 29 unit, 23 guards, 11 server-render, 36 PostgreSQL.

| Requirement | Where proven |
| --- | --- |
| Default preselection | unit; PostgreSQL (A: default first, selected, with its pin); render (default radio checked, its pin in the hidden inputs) |
| Selecting another address, switching repeatedly | unit (8-step sequence, no residue, phone from the previous address never survives); render |
| Pin preserved / invalidated when switching | unit (each address exposes only its own pin; A's pin is stale against B's text; B's pin invalidated by street/city edits); render (the other address's coordinates and phone are absent); guard (picker re-keyed, one `applyAddress` dispatch, only inside `chooseAddress`) |
| Legacy fallback with no rows / none with rows | PostgreSQL A (valid legacy pre-fills; invalid legacy yields none; rows present means stale legacy never used, even after deleting all addresses); render |
| Foreign address id rejected | PostgreSQL B on the real action: foreign, malformed, random and SQL-looking ids give the identical generic error; no order, cart and stock intact, victim's rows unchanged, nothing leaked; a `userId` form field is ignored; `getAddress` scoping |
| Editing without save leaves the saved address unchanged | PostgreSQL C (rows byte-identical, edited snapshot stored); only the literal `true` opts in |
| Explicit save, duplicate prevention, limit | PostgreSQL D: creates one non-default row, original untouched, default unchanged, first address becomes default; duplicates (case, spacing, other phone, other saved address, unmodified selection) add nothing; limit at 10 with order still placed; duplicate beats limit; retry with the same key; forced save failure leaves the order placed and the snapshot exact; 8 parallel saves give exactly one row, 6 parallel at 8 addresses give exactly 2 |
| Delivery notes validation and persistence | unit (trim, CRLF, blank, 300/301, Arabic, control and bidi characters); PostgreSQL E (stored in the snapshot, absent when blank, field error with the text echoed back, survive an unrelated failure, never in `Address`, per-order isolation) |
| Historical orders without notes | unit and PostgreSQL E (snapshot without notes or pin still parses) |
| Idempotency, payment behavior | PostgreSQL F: same key twice gives one order, one payment, one stock deduction and the first snapshot; totals, shipping 75, COD payment and status unchanged |
| Arabic and English, RTL/LTR | unit (all new keys exist, Arabic is Arabic, server validation messages localize); render (English and Arabic markup; no physical left/right classes in the picker; `dir="auto"` on address text and notes) |

**Mutation checks** (a protection broken, tests re-run, then restored and diffed): removing the ownership check fails 6 tests; saving
without opt-in fails 8; removing the duplicate check fails 6; dropping notes from the form data fails 11; removing the picker key fails 1
(a structural guard: see browser limits); letting a save set the default fails 8.

## Database migration status

**No migration was created or applied.** `prisma/` is byte-identical to the base; the newest migration is still
`20261128090000_add_address_book` (a test asserts it). Delivery notes use the existing `shippingAddress` JSON column. The 16
migrations were applied with `psql` only to create the verification database.

## Browser verification status

**No real browser was used, and no browser verification is claimed.** What exists instead: a pure model of the selection state, a
server render of the real `CheckoutForm` (initial markup only: no click, hydration, effect or geocoding), structural guards, and
PostgreSQL tests of the real server action. Not verified in a browser: interactive switching, focus management after a failed
submit, the map picker with a live Google Maps key (it needs a real map and geocoder), visual layout, and real RTL rendering.

## Remaining limitations

- The save-outcome notice is shown only when the customer is redirected straight to the order page (cash on delivery). On the
  online-payment path the customer leaves for the provider: the address is still saved or refused, but no notice appears.
- If the selected address is deleted in another tab, the order is refused with the generic message until the page is reloaded.
- A checkout save cannot change an existing address's phone or pin or attach a label; use the Address Book.
- Switching addresses resets the form to the saved record (edits to the previous selection are discarded); notes are kept.
- The Phase 4D.1 rollout procedure and its limits are unchanged. The deferred items from earlier checkpoints still apply
  (for example the uncontrolled profile form, country/postal code rules, and the Paymob Arabic country spelling for Phase 5).
- Delivery notes are customer-written free text in the order snapshot: personal data and an untrusted-input surface for any
  future AI feature (noted in `docs/roadmap.md`; the AI-0 documents themselves were left unchanged, since nothing in them became wrong).

## Confirmation

Phase 4F was **not** started. Phase 5 (Paymob) was **not** started and its code is byte-identical. No Nexora Intelligence code was
added. The Phase 4D and 4D.1 migrations and the 4D.1 rollout and recovery scripts were **not** modified.
