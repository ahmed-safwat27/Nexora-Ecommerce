/**
 * Client-safe app constants. These read `NEXT_PUBLIC_*` variables, which
 * Next.js inlines into the browser bundle at build time — safe to import
 * from both Server and Client Components.
 *
 * Server-only configuration (database URL, numeric limits) lives in
 * `lib/env.ts` instead, so secrets can never end up in a `NEXT_PUBLIC_*`
 * variable by accident.
 */
export const APP_NAME = process.env.NEXT_PUBLIC_APP_NAME || "Nexora";
export const APP_DESCRIPTION =
  process.env.NEXT_PUBLIC_APP_DESCRIPTION ||
  "A modern ecommerce platform built with Next.js";
export const SERVER_URL = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";

/**
 * Client-side Google Maps API key used only for the optional "refine
 * delivery location on map" checkout flow. Empty in any environment that
 * hasn't configured it — every caller must treat that as "Maps is
 * unavailable" and fall back to manual address entry, never as an error.
 */
export const GOOGLE_MAPS_API_KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || "";
export const isGoogleMapsConfigured = () => GOOGLE_MAPS_API_KEY.trim().length > 0;

/**
 * A variant (or product) with this many units or fewer — but more than zero —
 * is presented as "low stock". Single source of truth for every product and
 * availability component. Presentation only: checkout and stock claims never
 * read it.
 */
export const LOW_STOCK_THRESHOLD = 5;
