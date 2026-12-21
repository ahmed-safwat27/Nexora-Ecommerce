import { EGYPT_LATITUDE_RANGE, EGYPT_LONGITUDE_RANGE } from "@/lib/egypt-bounds";

/**
 * Client-safe coordinate checks for the map picker (Phase 4B).
 *
 * These apply the SAME rules the server applies in
 * `shippingLocationSchema` (global range + the Egypt delivery box from
 * `lib/egypt-bounds.ts`), but run before a position is ever used, reverse
 * geocoded or placed in a hidden form input. No new geographic restriction is
 * introduced: the server stays the authority and still re-validates.
 */

export type PinPosition = { lat: number; lng: number };

export type CoordinateCheck =
  | { ok: true; position: PinPosition }
  /** Not a finite latitude/longitude pair inside the global ranges. */
  | { ok: false; reason: "invalid" }
  /** A real coordinate, but outside the existing Egypt delivery area. */
  | { ok: false; reason: "outside-area" };

export function checkCoordinatePair(lat: unknown, lng: unknown): CoordinateCheck {
  if (typeof lat !== "number" || typeof lng !== "number") return { ok: false, reason: "invalid" };
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return { ok: false, reason: "invalid" };
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return { ok: false, reason: "invalid" };

  const withinEgypt =
    lat >= EGYPT_LATITUDE_RANGE.min &&
    lat <= EGYPT_LATITUDE_RANGE.max &&
    lng >= EGYPT_LONGITUDE_RANGE.min &&
    lng <= EGYPT_LONGITUDE_RANGE.max;
  if (!withinEgypt) return { ok: false, reason: "outside-area" };

  return { ok: true, position: { lat, lng } };
}

export type NudgeDirection = "north" | "south" | "east" | "west";

/** Roughly how far one keyboard nudge moves the pin, measured in screen pixels. */
export const NUDGE_PIXELS = 24;
const EARTH_CIRCUMFERENCE_METERS = 40_075_016.686;
const METERS_PER_DEGREE_LATITUDE = 111_320;

/**
 * Moves a position by about `NUDGE_PIXELS` on screen at the given zoom level,
 * so one press feels the same whether the customer is zoomed out to a district
 * or in to a building. Returns the input unchanged if it is not a valid pair.
 */
export function nudgePosition(position: PinPosition, direction: NudgeDirection, zoom: number): PinPosition {
  if (!checkCoordinatePair(position.lat, position.lng).ok) return position;
  const safeZoom = Number.isFinite(zoom) ? Math.min(Math.max(zoom, 1), 22) : 15;
  const metersPerPixel = (EARTH_CIRCUMFERENCE_METERS * Math.cos((position.lat * Math.PI) / 180)) / (256 * 2 ** safeZoom);
  const meters = metersPerPixel * NUDGE_PIXELS;
  const latitudeStep = meters / METERS_PER_DEGREE_LATITUDE;
  const longitudeStep = meters / (METERS_PER_DEGREE_LATITUDE * Math.max(Math.cos((position.lat * Math.PI) / 180), 0.01));

  switch (direction) {
    case "north": return { lat: position.lat + latitudeStep, lng: position.lng };
    case "south": return { lat: position.lat - latitudeStep, lng: position.lng };
    case "east": return { lat: position.lat, lng: position.lng + longitudeStep };
    case "west": return { lat: position.lat, lng: position.lng - longitudeStep };
  }
}
