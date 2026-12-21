/**
 * Broad Egypt-market bounding box used to sanity-check optional map
 * coordinates captured during checkout. Intentionally generous (covers the
 * Western Desert through the Sinai and south past Aswan) rather than a tight
 * fit around populated areas, since the goal is only to catch obviously
 * wrong data (map misclicks, bad client input), not to reject legitimate
 * delivery addresses.
 *
 * Kept in its own dependency-free module so client code (the map picker) can
 * apply exactly the same rule as the server without pulling zod into the
 * browser bundle. `lib/validators.ts` re-exports these constants, so existing
 * imports keep working and there is still a single source of truth.
 */
export const EGYPT_LATITUDE_RANGE = { min: 21.5, max: 32 } as const;
export const EGYPT_LONGITUDE_RANGE = { min: 24.5, max: 37 } as const;
