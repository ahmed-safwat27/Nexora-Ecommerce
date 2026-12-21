import { shippingLocationSchema, type ShippingLocation } from "@/lib/validators";

// Plain decimal degrees only, e.g. "30.0444" or "-31.2357".
const DECIMAL_COORDINATE = /^-?\d{1,3}(?:\.\d{1,17})?$/;

/**
 * Parses the optional Google Maps location fields submitted alongside
 * checkout.
 *
 * This is deliberately independent from the required address fields
 * (`checkoutSchema` / `shippingAddressSchema`): a missing, incomplete, or
 * out-of-range location here simply resolves to `undefined` instead of
 * failing checkout. Untrusted client input — a dragged map pin — must never
 * be able to block a manual, written-address checkout.
 */
export function parseOptionalLocation(formData: FormData): ShippingLocation | undefined {
  const rawLatitude = formData.get("latitude");
  const rawLongitude = formData.get("longitude");
  const hasLatitude = typeof rawLatitude === "string" && rawLatitude.trim() !== "";
  const hasLongitude = typeof rawLongitude === "string" && rawLongitude.trim() !== "";

  // No location submitted at all — the normal, expected manual-checkout case.
  if (!hasLatitude && !hasLongitude) return undefined;
  // Latitude without longitude (or vice versa) is incomplete client input;
  // drop it rather than blocking checkout over it.
  if (hasLatitude !== hasLongitude) return undefined;

  const rawFormattedAddress = formData.get("formattedAddress");
  const rawPlaceId = formData.get("placeId");

  // Coordinates must be plain decimal numbers. `z.coerce.number()` alone would
  // also accept hex ("0x1e"), exponent ("3e1") and padded strings, none of
  // which a real map ever submits, so treat them as corrupted input.
  if (!DECIMAL_COORDINATE.test(String(rawLatitude).trim()) || !DECIMAL_COORDINATE.test(String(rawLongitude).trim())) {
    return undefined;
  }

  const parsed = shippingLocationSchema.safeParse({
    latitude: rawLatitude,
    longitude: rawLongitude,
    formattedAddress: typeof rawFormattedAddress === "string" && rawFormattedAddress.trim() ? rawFormattedAddress : undefined,
    placeId: typeof rawPlaceId === "string" && rawPlaceId.trim() ? rawPlaceId : undefined,
  });

  return parsed.success ? parsed.data : undefined;
}
