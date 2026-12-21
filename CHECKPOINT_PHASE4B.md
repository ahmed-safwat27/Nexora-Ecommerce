# Phase 4B checkpoint - map picker reliability, address synchronization, geocoding

Base: `Nexora_PHASE4A_checkpoint.zip` (unchanged and preserved). Behavior is documented in
`docs/google-maps-setup.md` section 5.

## Modified / added files

Modified: `components/checkout/location-picker.tsx` (rewritten around the controller and session),
`components/checkout/checkout-form.tsx` (street and city controlled; props passed to the picker),
`lib/commerce/location.ts` (decimal-only coordinate parsing), `lib/validators.ts` (Egypt bounds now re-exported
from `lib/egypt-bounds.ts`, same values), `lib/i18n-dictionaries/en.ts`, `lib/i18n-dictionaries/ar.ts`
(32 new keys each), `types/google-maps.d.ts` (extended subset), `tests/maps-fallback.test.ts` (rewritten),
`docs/google-maps-setup.md` (section 5).

Added: `lib/egypt-bounds.ts`, `lib/maps/coordinates.ts`, `lib/maps/geocoding.ts`, `lib/maps/map-picker-controller.ts`,
`lib/maps/location-picker-session.ts`, `lib/maps/pin-address.ts`, `tests/helpers/fake-google-maps.ts`,
`tests/map-picker-controller.test.ts`, `tests/map-picker-session.test.ts`, `tests/map-coordinates.test.ts`, this file.

Not touched (verified by diff against Phase 4A): order creation, pricing, shipping, stock, coupons, COD, payments,
Paymob, `lib/actions/**`, `proxy.ts`, `lib/security-headers.ts`, the Maps loader (`lib/maps/google-maps-loader.ts`
and its hook), `prisma/**`. No new dependency. No schema change, no migration.

## Summary

1. Lifecycle: one Map and one Marker per sheet visit, created by `createMapPickerController`; the React effect
   no longer depends on the pin, so drags never rebuild the map or reset zoom. Cleanup removes all listeners.
2. Pin to address: validated pin, reverse geocoding with latest-action-wins sequencing, a suggestion that is
   applied to the street field only on an explicit "Use this as my address" (with Undo).
3. Address to pin: explicit "Find my address on the map" using the typed street and city; failures keep the
   previous pin and never invent coordinates.
4. Consistency: a confirmed pin is submitted only while it matches the street and city it was confirmed for.
5. Coordinates: client check and server parser share the Egypt bounds; the server also rejects hex/exponent spellings.
6. Marker: legacy `google.maps.Marker` retained (reason and migration plan in docs section 5.6).
7. Accessibility: place-at-center, four nudge buttons, click/tap, native buttons, named region and marker, live region.

## Verification (exact)

| Check | Result |
|---|---|
| `npx tsc --noEmit` | exit 0 |
| `npx eslint` | exit 0, no warnings, no rules suppressed |
| `npm test` (dummy `DATABASE_URL` and `SEED_PASSWORD`) | 529 tests, 523 pass, 0 fail, 6 skipped |
| Phase 4A baseline for comparison | 434 tests, 428 pass, 0 fail, 6 skipped |
| New / rewritten tests | controller 18, session+geocoding 35, coordinates/parsing/nudge/staleness 21, fallback/lifecycle/a11y/i18n 32 (was 11) |
| Mutation checks | removing the stale-response guard fails 6 tests; removing coordinate validation fails 4; skipping listener cleanup fails 3 |
| `next build` (placeholder env) | exit 0; picker chunks contain no zod |

The 6 skipped tests are the pre-existing HTTP/DB integration tests that need a running server or `TEST_DATABASE_URL`.
No database migration exists in this phase, so none was tested.

## NOT verified (honest limits)

- No browser and no Google API key were available. The picker has NOT been run against real Google Maps. Everything
  above is proven against mocks of Google's documented interfaces. Real marker dragging, click handling,
  geocoder responses (including how `ZERO_RESULTS` is reported), CSP behavior and touch use remain unconfirmed.
  Browser verification is deferred to the final Phase 4 verification stage.
- Picker UI behavior is covered by server rendering, source-level guards and the pure modules, not by a DOM
  test harness (none exists and none was added).
- Arabic copy was written for this phase and has not had a native-speaker review.

## Remaining limitations

- Apartment/floor/notes still share the single street-address field; there is no separate notes field until 4E.
  Replacement of that field is explicit and undoable, but a suggested street line replaces the whole field.
- Only street and city are controlled inputs. The other fields are still uncontrolled, so a failed submit can still
  reset them (audit H5, Phase 4C). Street and city keep their values.
- Saving the profile still drops coordinates and checkout still overwrites the saved address (audit H3/H4, Phase 4D).
- Marker migration to `AdvancedMarkerElement` is planned, not done.
