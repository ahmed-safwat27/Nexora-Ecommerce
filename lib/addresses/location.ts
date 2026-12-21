import { parseOptionalLocation } from "@/lib/commerce/location";
import { isPinStale, normalizeAddressText, type AddressText } from "@/lib/maps/pin-address";
import type { ShippingLocation } from "@/lib/validators";

/**
 * Preserve-or-invalidate rules for an address's map pin (Phase 4D). Pure and framework-free.
 *
 * A saved pin is only true for the street and city it was confirmed against. When an address is
 * edited, exactly one of these happens, and the stored map data is never nulled by accident:
 *
 *   1. A valid pin was supplied (the customer confirmed one, or the form round-tripped the existing
 *      one)                                                   -> store it.
 *   2. Street or city changed and no valid pin was supplied   -> clear the pin and its metadata
 *                                                                (never keep a pin for a different
 *                                                                written address).
 *   3. Street and city unchanged:
 *        - the form has no map fields at all (the profile)    -> keep the stored pin.
 *        - the map fields were sent empty (the customer removed the pin) -> clear it.
 *        - the map fields were sent but are unusable (garbage, out of area) -> keep the stored pin:
 *          invalid input is ignored, it is never allowed to erase good data.
 *
 * Coordinates are never inferred or fabricated; the only sources are the stored row and a pin that
 * passed `shippingLocationSchema` (pair rule + Egypt box, `lib/egypt-bounds.ts`).
 */

export type StoredLocation = {
  latitude: number | null;
  longitude: number | null;
  formattedAddress: string | null;
  placeId: string | null;
};

export const NO_LOCATION: StoredLocation = { latitude: null, longitude: null, formattedAddress: null, placeId: null };

export type LocationFields =
  /** The submitting form has no map fields (e.g. the profile form). */
  | { state: "absent" }
  /** Map fields were sent blank: no pin is selected. */
  | { state: "empty" }
  /** Map fields were sent but do not form a valid in-area pin. */
  | { state: "invalid" }
  | { state: "valid"; location: ShippingLocation };

export function readLocationFields(formData: FormData): LocationFields {
  const names = ["latitude", "longitude"] as const;
  if (!names.some((name) => formData.has(name))) return { state: "absent" };
  const valid = parseOptionalLocation(formData);
  if (valid) return { state: "valid", location: valid };
  const supplied = names.some((name) => {
    const value = formData.get(name);
    return typeof value === "string" ? value.trim() !== "" : value !== null;
  });
  return { state: supplied ? "invalid" : "empty" };
}

export function locationFromShipping(location: ShippingLocation): StoredLocation {
  return {
    latitude: location.latitude,
    longitude: location.longitude,
    formattedAddress: location.formattedAddress ?? null,
    placeId: location.placeId ?? null,
  };
}

export function decideLocation(input: {
  stored: StoredLocation;
  storedText: AddressText;
  nextText: AddressText;
  fields: LocationFields;
}): StoredLocation {
  const { stored, storedText, nextText, fields } = input;
  if (fields.state === "valid") return locationFromShipping(fields.location);
  if (isPinStale(normalizeAddressText(storedText), nextText)) return NO_LOCATION;
  if (fields.state === "empty") return NO_LOCATION;
  // "absent" or "invalid" with unchanged text: keep what is stored. Return ONLY the four map fields, never
  // `stored` itself: callers pass whole database rows, and the result is spread into an update, so returning
  // the object would silently re-apply the old name, label and phone over the customer's edits.
  return {
    latitude: stored.latitude,
    longitude: stored.longitude,
    formattedAddress: stored.formattedAddress,
    placeId: stored.placeId,
  };
}
