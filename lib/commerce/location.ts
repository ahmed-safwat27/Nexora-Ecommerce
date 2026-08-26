import { shippingLocationSchema, type ShippingLocation } from "@/lib/validators";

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

  const parsed = shippingLocationSchema.safeParse({
    latitude: rawLatitude,
    longitude: rawLongitude,
    formattedAddress: typeof rawFormattedAddress === "string" && rawFormattedAddress.trim() ? rawFormattedAddress : undefined,
    placeId: typeof rawPlaceId === "string" && rawPlaceId.trim() ? rawPlaceId : undefined,
  });

  return parsed.success ? parsed.data : undefined;
}
