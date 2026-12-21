# Phase 4C checkpoint - checkout form reliability, input preservation, validation UX

Base: `Nexora_PHASE4B_checkpoint.zip` (unchanged and preserved).

## Modified / added files

Modified: `components/checkout/checkout-form.tsx` (single state model, take-over submit, stable key, per-field errors,
focus, controlled payment radios), `components/checkout/location-picker.tsx` (reports street/city to the session; shows the
stale-lookup message), `lib/maps/location-picker-session.ts` (forward-lookup race fix), `lib/actions/order.actions.ts`
(failure return shapes only), `lib/validators.ts` (one shared phone schema), `lib/i18n-dictionaries/en.ts` and `ar.ts`
(1 key each: `mapFindStale`), `tests/map-picker-session.test.ts` (+12), `tests/maps-fallback.test.ts` (3 assertions updated
for intentional 4C changes), `docs/google-maps-setup.md` (section 6).

Added: `lib/phone.ts`, `lib/checkout/form-state.ts`, `tests/phone.test.ts`, `tests/checkout-form-state.test.ts`,
`tests/checkout-form-reliability.test.ts`, `docs/checkout-address-fields.md`, `docs/verification/` (harness doc, the
end-to-end jsdom harness and two experiments as `.example` files), this file.

Not changed (verified by diff against Phase 4B): `createOrder` and everything inside the order transaction, pricing, shipping,
stock, coupons, COD, Paymob and all of `lib/payments/**`, `lib/commerce/**`, `proxy.ts`, security headers, the Maps loader,
`prisma/**`, `package.json`, the lockfile. No schema change, no migration, no new dependency.

## What changed

1. **Single form model.** All six text fields and the payment method live in one reducer (`lib/checkout/form-state.ts`).
   Server results never write into it; there is no reducer action that accepts one.
2. **Submit handling.** Measured in React 19.2.4 + jsdom: an uncontrolled form is wiped and the payment radio reverts to COD after a
   failed `<form action>`, and a merely controlled radio ALSO reverts (React does not re-apply `checked` after the automatic reset).
   The form therefore keeps `action` (the pre-hydration fallback) but handles `onSubmit` with `preventDefault` +
   `startTransition(() => formAction(data))`, so no reset ever happens.
3. **Failure state.** Every failure of `placeOrderAction` goes through one helper and echoes the customer's own six fields and
   payment method (bounded to 300 chars each; never the checkout key, coordinates or anything server-side). Messages are the same
   curated strings as before; no stacks, DB errors or secrets; no customer content is logged. The echo only seeds the model at mount.
4. **Idempotency key** is held in state, so a retry reuses it even if the parent passes a new one.
5. **Duplicate submit** is guarded by the disabled button, `pending`, and a synchronous in-flight flag (found necessary: three
   submits in one tick all reached the server before the flag existed).
6. **Field errors** show per field, clear when that field is edited (the value stays), and focus moves to the first invalid field.
7. **Payment method** is controlled; COD always offered, PAYMOB only when enabled; it falls back to COD only if the option does not
   exist. The COD card's highlight is now dynamic (it was permanently highlighted).
8. **Forward-lookup race (4B carry-over).** A lookup is bound to the normalized street + city it started with; a result is discarded if
   either changed, and a result that already landed is undone (back to the previous valid pin) if the text changes before confirmation.
9. **Phone.** `lib/phone.ts` converts Arabic-Indic and Eastern Arabic/Persian digits to ASCII, strips invisible bidi marks, turns NBSP
   into a space; leading zeroes, `+` and the customer's own spacing/punctuation are preserved; no country code added. One shared
   schema for checkout, profile, saved address, order snapshot and Paymob.
10. **Postal code and country** unchanged (see `docs/checkout-address-fields.md` for the consumer analysis and recommendations).

## Verification (exact)

| Check | Result |
|---|---|
| `npx tsc --noEmit` | exit 0 |
| `npx eslint` | exit 0, no warnings, no rules suppressed |
| `npm test`, no database (dummy `DATABASE_URL`, `SEED_PASSWORD`) | 607 tests, 601 pass, 0 fail, 6 skipped |
| Phase 4B baseline, same conditions | 529 tests, 523 pass, 0 fail, 6 skipped |
| `npm test` against an isolated PostgreSQL 16 (all 15 existing migrations applied, `TEST_DATABASE_URL`) | 676 tests, 675 pass, 1 fail |
| `next build` (placeholder env) | exit 0; checkout client chunks contain no zod |
| jsdom end-to-end harness (real `CheckoutForm` + real `placeOrderAction`, session/DB/payments/redirect stubbed) | 53/53 checks, reproduced from the archived copy |

New automated tests: 78 (phone 18, form model 25, form reliability 23, session race +12). Mutation checks: removing the discard-in-flight
guard fails 3 session tests; removing the undo-after-landing logic fails 2.

**The one database-backed failure is pre-existing and unrelated:** `cart-lifecycle-db.test.ts` "B. logout retires the guest identity"
asserts the exact list of public cart actions and omits `getCartItemCount`, which `lib/actions/cart.actions.ts` has exported since at least
the Phase 3E checkpoint. It fails identically on the untouched Phase 4B tree against the same database and was never noticed because the
test is skipped without a database. It was not modified (outside this phase's scope).

With the database, the order tests ran and passed on the Phase 4C code: manipulated client price ignored, coupon `usageLimit=1`
under concurrency, payment-event idempotency and concurrent stock claims, inventory ledger integrity, notifications, cart persistence.
Still skipped even with a database (they need a running server): the three HTTP redirect/canonical-page suites (suites 56-58).
Without a database the skipped ones are the HTTP suites and the database-backed suites above.

Failure scenarios in the brief and where they are proven: invalid name/street/city/postal/country/phone, server validation failure, stock
changed, coupon invalid, order-creation failure, Paymob initialization error and retry: end to end in the jsdom harness, and for the
value/echo/error logic in `tests/checkout-form-state.test.ts`; the source-level guards are in `tests/checkout-form-reliability.test.ts`.

## NOT verified (honest limits)

- **No real browser.** The form behavior is verified in jsdom with React 19.2.4, which is not a browser. Safari/Chrome/mobile
  behavior of the submit takeover, focus movement and native validation was not exercised.
- **No Google Maps run.** The map was not run against real Google; Maps verification stays deferred to the final Phase 4 stage.
- The jsdom harness is not part of `npm test` (jsdom is not a dependency, by design); it is a documented, reproducible `.example` script.
- The pre-hydration native POST fallback (the `action` prop and the echo seeding) is implemented but not exercised by any test.
- The Paymob initialization failure was tested with the provider and database stubbed, not against Paymob.
- The new Arabic string has not had a native-speaker review.

## Remaining issues

- A failure message appears in the order-summary column; on a narrow screen it can be below the fold (it is announced via `role="alert"`).
- Paymob receives "مصر" unmapped (only "Egypt"/"EG" become "EG"); recommended for the Phase 5 Paymob work.
- Phase 4D items remain: profile save drops coordinates, checkout overwrites the saved address, single address only.
- The stale `getCartItemCount` assertion above needs a one-line update by whoever owns the cart tests.
