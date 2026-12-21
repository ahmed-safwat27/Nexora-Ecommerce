import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseOptionalLocation } from "../lib/commerce/location";
import { checkCoordinatePair, nudgePosition, NUDGE_PIXELS } from "../lib/maps/coordinates";
import { isPinStale, normalizeAddressText } from "../lib/maps/pin-address";
import { EGYPT_LATITUDE_RANGE, EGYPT_LONGITUDE_RANGE, shippingLocationSchema } from "../lib/validators";
import { EGYPT_LATITUDE_RANGE as SOURCE_LAT, EGYPT_LONGITUDE_RANGE as SOURCE_LNG } from "../lib/egypt-bounds";

function form(values: Record<string, string | undefined>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) if (value !== undefined) data.set(key, value);
  return data;
}

describe("4B coordinate validation (client check)", () => {
  it("accepts valid Egyptian coordinates, including real cities and the box edges", () => {
    const places = [
      [30.0444, 31.2357], // Cairo
      [31.2001, 29.9187], // Alexandria
      [24.0889, 32.8998], // Aswan
      [27.9158, 34.33],   // Sharm el-Sheikh
      [25.6872, 32.6396], // Luxor
      [21.5, 24.5], [32, 37], [21.5, 37], [32, 24.5],
    ];
    for (const [lat, lng] of places) {
      assert.deepEqual(checkCoordinatePair(lat, lng), { ok: true, position: { lat, lng } }, `${lat},${lng}`);
    }
  });

  it("rejects NaN, infinite, non-number and missing values as invalid", () => {
    for (const [lat, lng] of [
      [Number.NaN, 31], [30, Number.NaN], [Number.NaN, Number.NaN],
      [Number.POSITIVE_INFINITY, 31], [30, Number.NEGATIVE_INFINITY],
      ["30", 31], [30, "31"], [null, null], [undefined, 31], [30, undefined], [{}, []],
    ]) {
      assert.deepEqual(checkCoordinatePair(lat, lng), { ok: false, reason: "invalid" }, `${String(lat)},${String(lng)}`);
    }
  });

  it("rejects values outside the global latitude/longitude ranges as invalid", () => {
    for (const [lat, lng] of [[90.0001, 31], [-90.0001, 31], [30, 180.0001], [30, -180.0001], [1000, 1000]]) {
      assert.deepEqual(checkCoordinatePair(lat, lng), { ok: false, reason: "invalid" });
    }
  });

  it("flags real coordinates outside the existing Egypt delivery area as outside-area", () => {
    for (const [lat, lng] of [[48.8566, 2.3522], [21.4999, 31], [32.0001, 31], [30, 24.4999], [30, 37.0001], [0, 0], [-33.9, 18.4]]) {
      assert.deepEqual(checkCoordinatePair(lat, lng), { ok: false, reason: "outside-area" }, `${lat},${lng}`);
    }
  });

  it("applies exactly the same bounds as the server schema (single source of truth)", () => {
    assert.deepEqual(EGYPT_LATITUDE_RANGE, SOURCE_LAT);
    assert.deepEqual(EGYPT_LONGITUDE_RANGE, SOURCE_LNG);
    for (let lat = 20; lat <= 33; lat += 0.5) {
      for (let lng = 23; lng <= 38; lng += 0.5) {
        const client = checkCoordinatePair(lat, lng).ok;
        const server = shippingLocationSchema.safeParse({ latitude: lat, longitude: lng }).success;
        assert.equal(client, server, `client/server disagree at ${lat},${lng}`);
      }
    }
  });
});

describe("4B server-side coordinate integrity (parseOptionalLocation)", () => {
  it("accepts a valid pair, with or without geocoder metadata", () => {
    const bare = parseOptionalLocation(form({ latitude: "30.0444", longitude: "31.2357" }));
    assert.equal(bare?.latitude, 30.0444);
    assert.equal(bare?.longitude, 31.2357);
    assert.equal(bare?.formattedAddress, undefined);
    assert.equal(bare?.placeId, undefined);
    const full = parseOptionalLocation(form({ latitude: "30.0444", longitude: "31.2357", formattedAddress: "12 Tahrir St", placeId: "abc" }));
    assert.equal(full?.formattedAddress, "12 Tahrir St");
    assert.equal(full?.placeId, "abc");
  });

  it("treats missing, blank and one-sided coordinates as 'no location' (never a partial pair)", () => {
    assert.equal(parseOptionalLocation(form({})), undefined);
    assert.equal(parseOptionalLocation(form({ latitude: "", longitude: "" })), undefined);
    assert.equal(parseOptionalLocation(form({ latitude: "   ", longitude: "  " })), undefined);
    assert.equal(parseOptionalLocation(form({ latitude: "30.0444" })), undefined);
    assert.equal(parseOptionalLocation(form({ longitude: "31.2357" })), undefined);
    assert.equal(parseOptionalLocation(form({ latitude: "30.0444", longitude: "" })), undefined);
  });

  it("rejects NaN, Infinity and non-numeric text", () => {
    for (const bad of ["NaN", "Infinity", "-Infinity", "abc", "30,5", "30..4", "--30", "+30.5", "1_0", "30.", ".5"]) {
      assert.equal(parseOptionalLocation(form({ latitude: bad, longitude: "31.2" })), undefined, `latitude ${bad}`);
      assert.equal(parseOptionalLocation(form({ latitude: "30.1", longitude: bad })), undefined, `longitude ${bad}`);
    }
  });

  it("rejects hex, exponent and padded-zero spellings that Number() would coerce", () => {
    for (const bad of ["0x1e", "3e1", "3E1", "0b11110", "0o36", "1e1"]) {
      assert.equal(parseOptionalLocation(form({ latitude: bad, longitude: "31.2" })), undefined, bad);
    }
  });

  it("rejects out-of-range and out-of-Egypt pairs", () => {
    for (const [lat, lng] of [["91", "31"], ["-91", "31"], ["30", "181"], ["30", "-181"], ["48.8566", "2.3522"], ["21.4", "31"], ["30", "24.4"]]) {
      assert.equal(parseOptionalLocation(form({ latitude: lat, longitude: lng })), undefined, `${lat},${lng}`);
    }
  });

  it("accepts the Egypt box edges and full-precision decimals a real map produces", () => {
    assert.ok(parseOptionalLocation(form({ latitude: "21.5", longitude: "24.5" })));
    assert.ok(parseOptionalLocation(form({ latitude: "32", longitude: "37" })));
    assert.ok(parseOptionalLocation(form({ latitude: "30.04440000000001", longitude: "31.235700000000001" })));
    assert.ok(parseOptionalLocation(form({ latitude: " 30.0444 ", longitude: " 31.2357 " })), "surrounding whitespace is tolerated");
  });

  it("drops over-long metadata rather than storing it, and never lets metadata alone create a location", () => {
    assert.equal(parseOptionalLocation(form({ latitude: "30.0444", longitude: "31.2357", formattedAddress: "x".repeat(301) })), undefined);
    assert.equal(parseOptionalLocation(form({ formattedAddress: "12 Tahrir St", placeId: "abc" })), undefined);
  });
});

describe("4B keyboard nudge math", () => {
  const cairo = { lat: 30.0444, lng: 31.2357 };

  it("moves in the named geographic direction only", () => {
    const north = nudgePosition(cairo, "north", 15);
    const south = nudgePosition(cairo, "south", 15);
    const east = nudgePosition(cairo, "east", 15);
    const west = nudgePosition(cairo, "west", 15);
    assert.ok(north.lat > cairo.lat && north.lng === cairo.lng);
    assert.ok(south.lat < cairo.lat && south.lng === cairo.lng);
    assert.ok(east.lng > cairo.lng && east.lat === cairo.lat);
    assert.ok(west.lng < cairo.lng && west.lat === cairo.lat);
  });

  it("moves roughly NUDGE_PIXELS on screen: about 24 px ≈ 100 m at zoom 15, shrinking as the map zooms in", () => {
    const metersNorth = (zoom: number) => (nudgePosition(cairo, "north", zoom).lat - cairo.lat) * 111_320;
    assert.ok(metersNorth(15) > 90 && metersNorth(15) < 120, `zoom 15: ${metersNorth(15)} m for ${NUDGE_PIXELS}px`);
    assert.ok(metersNorth(19) < metersNorth(15) / 10);
    assert.ok(metersNorth(10) > metersNorth(15) * 10);
  });

  it("opposite nudges cancel out", () => {
    const back = nudgePosition(nudgePosition(cairo, "east", 16), "west", 16);
    assert.ok(Math.abs(back.lng - cairo.lng) < 1e-9 && back.lat === cairo.lat);
  });

  it("is safe with bad zoom values and leaves an invalid position untouched", () => {
    for (const zoom of [Number.NaN, Number.POSITIVE_INFINITY, -5, 99]) {
      const moved = nudgePosition(cairo, "north", zoom);
      assert.ok(Number.isFinite(moved.lat) && moved.lat > cairo.lat);
    }
    const bad = { lat: Number.NaN, lng: 31 };
    assert.equal(nudgePosition(bad, "north", 15), bad);
  });
});

describe("4B pin ↔ written address consistency", () => {
  const confirmedFor = { address: "12 Tahrir St", city: "Cairo" };
  const snapshot = normalizeAddressText(confirmedFor);

  it("an unchanged address keeps the pin valid", () => {
    assert.equal(isPinStale(snapshot, confirmedFor), false);
  });

  it("harmless edits (case, extra spaces, Unicode form) do not invalidate it", () => {
    assert.equal(isPinStale(snapshot, { address: "  12   TAHRIR st ", city: " cairo" }), false);
    assert.equal(isPinStale(normalizeAddressText({ address: "شارع التحرير ١٢", city: "القاهرة" }), { address: "شارع  التحرير ١٢", city: "القاهرة " }), false);
  });

  it("changing the street or the city makes the pin stale, so it is withheld until re-confirmed", () => {
    assert.equal(isPinStale(snapshot, { address: "14 Tahrir St", city: "Cairo" }), true);
    assert.equal(isPinStale(snapshot, { address: "12 Tahrir St", city: "Giza" }), true);
    assert.equal(isPinStale(snapshot, { address: "", city: "" }), true);
  });

  it("street/city boundary cannot be confused ('a|b' vs 'ab')", () => {
    assert.notEqual(normalizeAddressText({ address: "ab", city: "" }), normalizeAddressText({ address: "a", city: "b" }));
  });

  it("applying a suggested street counts as an address change until the pin is confirmed again", () => {
    assert.equal(isPinStale(snapshot, { address: "12 Tahrir Street", city: "Cairo" }), true);
  });
});
