import { checkCoordinatePair, type PinPosition } from "@/lib/maps/coordinates";

/**
 * Forward and reverse geocoding for the checkout map picker (Phase 4B).
 *
 * Every function here resolves to a typed outcome and never throws or rejects,
 * so callers can never have a Google/network problem escape into React. A
 * geocoding problem is always recoverable: the pin's coordinates and the
 * customer's written address stay exactly as they were.
 */

/** The only part of `google.maps.Geocoder` this module needs. */
export type GeocoderLike = Pick<GoogleGeocoder, "geocode">;

export const GEOCODE_TIMEOUT_MS = 10_000;
/** Matches the `region=EG` bias already used by the loader. A bias, not a restriction. */
export const GEOCODE_REGION = "EG";
/** Matches `shippingAddressSchema.address.max(200)`. */
export const MAX_SUGGESTED_ADDRESS_LENGTH = 200;

export type AddressSuggestion = {
  /** Google's full description of the place. Informational; stored with a confirmed pin. */
  formattedAddress: string;
  /** What "Use this as my address" would write into the street-address field. */
  streetLine: string;
  placeId?: string;
};

export type ReverseGeocodeOutcome =
  | { status: "ok"; suggestion: AddressSuggestion }
  | { status: "no-result" }
  | { status: "error" };

export type ForwardGeocodeOutcome =
  | {
      status: "ok";
      position: PinPosition;
      formattedAddress?: string;
      placeId?: string;
      /** Partial or low-precision match: tell the customer to check the pin. */
      approximate: boolean;
    }
  | { status: "no-result" }
  /** Google found a place, but it is outside the existing Egypt delivery area. */
  | { status: "outside-area" }
  | { status: "error" };

class GeocodeTimeoutError extends Error {}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new GeocodeTimeoutError("Geocoding timed out")), timeoutMs);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error: unknown) => { clearTimeout(timer); reject(error); },
    );
  });
}

/** Google reports "nothing found" as a rejection with this status code in promise mode. */
function isZeroResults(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ZERO_RESULTS";
}

function findComponent(result: GoogleGeocoderResult, type: string): string | undefined {
  return result.address_components?.find((component) => component.types.includes(type))?.long_name;
}

/**
 * Picks the address worth suggesting from Google's reverse-geocoding results.
 *
 * - Plus-code results ("8GQ8+X2 Cairo") are skipped: they are not an address a
 *   courier can use.
 * - Prefers a result that has a street (`route`) and builds a short street line
 *   ("12 Tahrir St") from it, so city/governorate/postal code the customer
 *   already typed elsewhere are not duplicated into the street field.
 * - Falls back to the full formatted address when no street is known.
 */
export function pickAddressSuggestion(results: readonly GoogleGeocoderResult[]): AddressSuggestion | undefined {
  const usable = results.filter(
    (result) => result.formatted_address?.trim() && !(result.types ?? []).includes("plus_code"),
  );
  if (usable.length === 0) return undefined;

  const withRoute = usable.find((result) => findComponent(result, "route"));
  if (withRoute) {
    const route = findComponent(withRoute, "route") as string;
    const number = findComponent(withRoute, "street_number");
    return {
      formattedAddress: withRoute.formatted_address.trim(),
      streetLine: [number, route].filter(Boolean).join(" ").slice(0, MAX_SUGGESTED_ADDRESS_LENGTH),
      placeId: withRoute.place_id || undefined,
    };
  }

  const first = usable[0];
  return {
    formattedAddress: first.formatted_address.trim(),
    streetLine: first.formatted_address.trim().slice(0, MAX_SUGGESTED_ADDRESS_LENGTH),
    placeId: first.place_id || undefined,
  };
}

export async function reverseGeocode(
  geocoder: GeocoderLike | undefined,
  position: PinPosition,
  timeoutMs = GEOCODE_TIMEOUT_MS,
): Promise<ReverseGeocodeOutcome> {
  // Never send an invalid or out-of-area position to Google.
  if (!geocoder || !checkCoordinatePair(position.lat, position.lng).ok) return { status: "error" };
  try {
    const response = await withTimeout(geocoder.geocode({ location: { lat: position.lat, lng: position.lng } }), timeoutMs);
    const suggestion = pickAddressSuggestion(response?.results ?? []);
    return suggestion ? { status: "ok", suggestion } : { status: "no-result" };
  } catch (error) {
    return isZeroResults(error) ? { status: "no-result" } : { status: "error" };
  }
}

/** "street, city" exactly as typed; the city is optional, the street is not. */
export function buildForwardQuery(input: { address: string; city: string }): string {
  return [input.address, input.city]
    .map((part) => part.trim().replace(/\s+/g, " "))
    .filter(Boolean)
    .join(", ");
}

export async function forwardGeocode(
  geocoder: GeocoderLike | undefined,
  query: string,
  timeoutMs = GEOCODE_TIMEOUT_MS,
): Promise<ForwardGeocodeOutcome> {
  if (!geocoder || !query.trim()) return { status: "error" };
  try {
    const response = await withTimeout(geocoder.geocode({ address: query, region: GEOCODE_REGION }), timeoutMs);
    const result = response?.results?.[0];
    const location = result?.geometry?.location;
    if (!result || !location) return { status: "no-result" };

    const check = checkCoordinatePair(location.lat(), location.lng());
    if (!check.ok) {
      // A non-finite/invalid coordinate from Google is an error; a real one
      // outside the existing delivery area is reported as such.
      return check.reason === "outside-area" ? { status: "outside-area" } : { status: "error" };
    }

    const locationType = result.geometry?.location_type;
    return {
      status: "ok",
      position: check.position,
      formattedAddress: result.formatted_address?.trim() || undefined,
      placeId: result.place_id || undefined,
      approximate: result.partial_match === true || locationType === "APPROXIMATE" || locationType === "GEOMETRIC_CENTER",
    };
  } catch (error) {
    return isZeroResults(error) ? { status: "no-result" } : { status: "error" };
  }
}
