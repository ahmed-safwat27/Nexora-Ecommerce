# Checkout address fields: phone, postal code and country (Phase 4C)

## Phone

One rule, defined once (`phoneNumberSchema` in `lib/validators.ts`) and shared
by checkout, the profile and every saved address and order snapshot. Before
validation, `normalizePhoneInput` (`lib/phone.ts`) converts Arabic-Indic
(U+0660-0669) and Eastern Arabic/Persian (U+06F0-06F9) digits to ASCII, removes
invisible direction marks, and turns non-breaking spaces into spaces. It does
not touch leading zeroes, a leading `+`, or the customer's own spaces,
parentheses and hyphens, adds no country code, rewrites no prefix, and strips no
invalid characters (those are rejected by the unchanged ASCII pattern). The
accepted shape and the error messages are unchanged, and server validation stays
authoritative. The form keeps what the customer typed (including Arabic digits)
after a failure; the stored value, the order snapshot and the Paymob payload are
ASCII.

## Postal code and country: unchanged, and why

Both remain required with the same rules and the same storage (free text).
Findings from inspecting every consumer:

- **Order snapshot and admin/customer order pages**: display the stored strings.
- **Shipping**: flat fee, not derived from either field.
- **Customer profile**: stores the same strings.
- **Paymob** (`lib/payments/providers/paymob-utils.ts` (line 78-81)): `postal_code` is sent from the
  stored value, so making the postal code optional would need a decision about
  what Paymob should receive (it expects a value in `billing_data`); not changed.
  `country` is mapped to `"EG"` when it reads "Egypt", "EG" (any case) or the Arabic "مصر" (Phase 5), ignoring surrounding or
  doubled whitespace and invisible direction marks (`normalizePaymobCountry` in `lib/payments/providers/paymob-utils.ts`).
  Any other value is passed through exactly as stored and is never guessed into Egypt. The mapping shapes only the outgoing
  Paymob payload: the stored address, the order snapshot and the customer-facing display keep what the customer entered, and no
  migration or backfill was needed. Covered by `tests/paymob-country.test.ts` and by `tests/integration/paymob-db.test.ts`.

Recommendations for later address-management work (needs an approved migration
plan; nothing was changed):

1. Replace the free-text country with a selectable ISO 3166 code stored
   alongside a display name, with a backfill for existing orders and profiles.
2. Decide Paymob's fallback for a missing postal code, then consider making the
   postal code optional for Egypt, where it is rarely used.
3. ~~Until then, map "مصر" to "EG" in the Paymob payload.~~ Done in Phase 5 (see above); the other two items are unchanged.

## Delivery notes (Phase 4E)

An optional, separate **Delivery notes** field was added in Phase 4E (apartment, floor, entrance, courier instructions;
300 characters; Arabic and English). It is validated on the server, stored only in the order's `shippingAddress` snapshot,
and is not sent to Paymob, so the Paymob payload described above is unchanged. See `docs/address-book.md` section 11.
