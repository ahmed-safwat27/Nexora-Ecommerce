import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { pickAddressSuggestion, buildForwardQuery, reverseGeocode, forwardGeocode } from "../lib/maps/geocoding";
import {
  createPickerSession,
  FOUND_ADDRESS_ZOOM,
  MIN_FIND_ADDRESS_LENGTH,
  type MarkerMove,
} from "../lib/maps/location-picker-session";
import {
  controllableGeocoder,
  forwardResult,
  streetResult,
  tick,
  wait,
  zeroResultsError,
} from "./helpers/fake-google-maps";

type MarkerCall = Parameters<MarkerMove>;

function setup(options: { nudgeDebounceMs?: number; geocodeTimeoutMs?: number; noGeocoder?: boolean } = {}) {
  const geo = controllableGeocoder();
  const markerCalls: MarkerCall[] = [];
  const session = createPickerSession({
    getGeocoder: () => (options.noGeocoder ? undefined : geo.geocoder),
    moveMarker: (...args) => markerCalls.push(args),
    nudgeDebounceMs: options.nudgeDebounceMs ?? 0,
    geocodeTimeoutMs: options.geocodeTimeoutMs,
  });
  return { ...geo, session, markerCalls };
}

const CAIRO = { lat: 30.0444, lng: 31.2357 };
const GIZA = { lat: 30.0131, lng: 31.2089 };

describe("4B session: no request without a customer action", () => {
  it("resetting to a saved pin performs no geocoding and just seeds the draft", () => {
    const { session, calls } = setup();
    session.reset({ latitude: 30.05, longitude: 31.24, formattedAddress: "Saved", placeId: "p" });
    assert.equal(calls.length, 0);
    assert.equal(session.getState().draft?.formattedAddress, "Saved");
    assert.equal(session.getState().reverse.status, "idle");
    assert.equal(session.getState().forward.status, "idle");
  });
});

describe("4B session: reverse geocoding (pin → address)", () => {
  it("success: shows a suggestion, keeps the coordinates, and does NOT change any text", async () => {
    const { session, calls } = setup();
    session.movePin(CAIRO, "drag");
    assert.equal(session.getState().reverse.status, "loading");
    assert.deepEqual(calls[0].request, { location: CAIRO });

    calls[0].resolve([streetResult("12 Tahrir St, Dokki, Giza, Egypt", "Tahrir St", "12")]);
    await tick();

    const state = session.getState();
    assert.equal(state.reverse.status, "ready");
    if (state.reverse.status !== "ready") return;
    assert.equal(state.reverse.suggestion.streetLine, "12 Tahrir St");
    assert.equal(state.reverse.applied, false, "nothing applied without an explicit action");
    assert.equal(state.draft?.latitude, CAIRO.lat);
    assert.equal(state.draft?.formattedAddress, "12 Tahrir St, Dokki, Giza, Egypt");
    assert.equal(state.draft?.placeId, "place-1");
  });

  it("the suggestion is only released by an explicit applySuggestion(), and only once", async () => {
    const { session, calls } = setup();
    session.movePin(CAIRO, "click");
    calls[0].resolve([streetResult("Formatted, Egypt", "Nile Corniche")]);
    await tick();

    assert.equal(session.applySuggestion(), "Nile Corniche");
    assert.equal(session.applySuggestion(), undefined, "a second apply returns nothing");
    const state = session.getState();
    assert.ok(state.reverse.status === "ready" && state.reverse.applied);

    session.revertApplied();
    assert.equal(session.applySuggestion(), "Nile Corniche", "after Undo it can be applied again");
  });

  it("'keep what I typed' dismisses the proposal and leaves the pin", async () => {
    const { session, calls } = setup();
    session.movePin(CAIRO, "drag");
    calls[0].resolve([streetResult("X, Egypt", "X St")]);
    await tick();
    session.dismissSuggestion();
    assert.equal(session.getState().reverse.status, "idle");
    assert.equal(session.getState().draft?.latitude, CAIRO.lat);
    assert.equal(session.applySuggestion(), undefined);
  });

  it("failure: keeps the coordinates, reports an error, makes no text available", async () => {
    const { session, calls } = setup();
    session.movePin(CAIRO, "drag");
    calls[0].reject(new Error("network down"));
    await tick();
    const state = session.getState();
    assert.equal(state.reverse.status, "error");
    assert.equal(state.draft?.latitude, CAIRO.lat);
    assert.equal(state.draft?.longitude, CAIRO.lng);
    assert.equal(session.applySuggestion(), undefined);
  });

  it("no result: ZERO_RESULTS rejection, empty results and plus-code-only results all mean 'no address', pin kept", async () => {
    for (const respond of [
      (call: { reject(e: unknown): void; resolve(r: unknown[]): void }) => call.reject(zeroResultsError()),
      (call: { reject(e: unknown): void; resolve(r: unknown[]): void }) => call.resolve([]),
      (call: { reject(e: unknown): void; resolve(r: unknown[]): void }) =>
        call.resolve([{ formatted_address: "8GQ8+X2 Cairo", place_id: "pc", types: ["plus_code"] }]),
    ]) {
      const { session, calls } = setup();
      session.movePin(CAIRO, "drag");
      respond(calls[0]);
      await tick();
      assert.equal(session.getState().reverse.status, "no-result");
      assert.equal(session.getState().draft?.latitude, CAIRO.lat);
    }
  });

  it("a hung lookup times out into an error (network disconnection) and keeps the pin", async () => {
    const { session } = setup({ geocodeTimeoutMs: 20 });
    session.movePin(CAIRO, "drag");
    await wait(80);
    assert.equal(session.getState().reverse.status, "error");
    assert.equal(session.getState().draft?.latitude, CAIRO.lat);
  });

  it("a missing or throwing geocoder is an error state, never an exception", async () => {
    const none = setup({ noGeocoder: true });
    none.session.movePin(CAIRO, "drag");
    await tick();
    assert.equal(none.session.getState().reverse.status, "error");

    const throwing = createPickerSession({ getGeocoder: () => { throw new Error("sdk missing"); }, moveMarker: () => undefined, nudgeDebounceMs: 0 });
    throwing.movePin(CAIRO, "drag");
    await tick();
    assert.equal(throwing.getState().reverse.status, "error");
    assert.equal(throwing.getState().draft?.latitude, CAIRO.lat);
  });
});

describe("4B session: out-of-order responses", () => {
  it("an older reverse response arriving AFTER a newer pin never overwrites it", async () => {
    const { session, calls } = setup();
    session.movePin(CAIRO, "drag"); // request 0
    session.movePin(GIZA, "drag");  // request 1

    calls[1].resolve([streetResult("Giza address, Egypt", "Giza St", "1", "giza")]);
    await tick();
    calls[0].resolve([streetResult("Cairo address, Egypt", "Cairo St", "9", "cairo")]);
    await tick();

    const state = session.getState();
    assert.equal(state.draft?.latitude, GIZA.lat);
    assert.equal(state.draft?.placeId, "giza");
    assert.ok(state.reverse.status === "ready" && state.reverse.suggestion.streetLine === "1 Giza St");
  });

  it("an older FAILURE after a newer pin cannot clobber the newer state either", async () => {
    const { session, calls } = setup();
    session.movePin(CAIRO, "drag");
    session.movePin(GIZA, "drag");
    calls[1].resolve([streetResult("Giza, Egypt", "Giza St")]);
    await tick();
    calls[0].reject(new Error("late failure"));
    await tick();
    assert.equal(session.getState().reverse.status, "ready");
  });

  it("an older reverse response after a forward lookup is ignored", async () => {
    const { session, calls } = setup();
    session.movePin(CAIRO, "drag");                       // reverse #0
    void session.findAddress({ address: "12 Tahrir St", city: "Cairo" }); // forward #1
    calls[1].resolve([forwardResult(GIZA.lat, GIZA.lng)]);
    await tick();
    calls[0].resolve([streetResult("Old pin address, Egypt", "Old St")]);
    await tick();

    const state = session.getState();
    assert.equal(state.forward.status, "found");
    assert.equal(state.draft?.latitude, GIZA.lat);
    assert.equal(state.reverse.status, "idle", "no stale suggestion for a pin that is no longer current");
  });

  it("an older forward response after a newer pin move is ignored", async () => {
    const { session, calls } = setup();
    const finding = session.findAddress({ address: "12 Tahrir St", city: "Cairo" });
    session.movePin(CAIRO, "drag");
    calls[0].resolve([forwardResult(GIZA.lat, GIZA.lng)]);
    await finding;
    assert.equal(session.getState().draft?.latitude, CAIRO.lat, "the newer manual pin wins");
    assert.notEqual(session.getState().forward.status, "found");
  });

  it("cancel() (sheet closed / unmounted) drops everything still in flight", async () => {
    const { session, calls } = setup();
    session.movePin(CAIRO, "drag");
    session.cancel();
    calls[0].resolve([streetResult("X, Egypt", "X St")]);
    await tick();
    assert.equal(session.getState().reverse.status, "loading", "state untouched by a response after cancel");
  });

  it("reset() starts a clean visit and also invalidates responses from the previous one", async () => {
    const { session, calls } = setup();
    session.movePin(CAIRO, "drag");
    session.reset(undefined);
    calls[0].resolve([streetResult("X, Egypt", "X St")]);
    await tick();
    assert.equal(session.getState().draft, undefined);
    assert.equal(session.getState().reverse.status, "idle");
  });
});

describe("4B session: coordinate validation", () => {
  it("rejects NaN, Infinity, out-of-range and out-of-Egypt positions without any request", () => {
    for (const bad of [
      { lat: Number.NaN, lng: 31 },
      { lat: 30, lng: Number.NaN },
      { lat: Number.POSITIVE_INFINITY, lng: 31 },
      { lat: 30, lng: Number.NEGATIVE_INFINITY },
      { lat: 91, lng: 31 },
      { lat: 30, lng: 181 },
    ]) {
      const { session, calls } = setup();
      session.movePin(bad, "click");
      assert.equal(session.getState().notice, "invalid-position", JSON.stringify(bad));
      assert.equal(session.getState().draft, undefined);
      assert.equal(calls.length, 0);
    }
    for (const outside of [{ lat: 48.85, lng: 2.35 }, { lat: 21.4, lng: 31 }, { lat: 30, lng: 24.4 }, { lat: 32.1, lng: 31 }]) {
      const { session, calls } = setup();
      session.movePin(outside, "drag");
      assert.equal(session.getState().notice, "outside-area");
      assert.equal(calls.length, 0);
    }
  });

  it("a rejected move puts the marker back on the last valid pin (or hides it if none)", async () => {
    const { session, calls, markerCalls } = setup();
    session.movePin({ lat: 48.85, lng: 2.35 }, "drag");
    assert.deepEqual(markerCalls.at(-1), [undefined, { recenter: false }]);

    session.movePin(CAIRO, "drag");
    calls[0].resolve([streetResult("X, Egypt", "X St")]);
    await tick();
    session.movePin({ lat: 48.85, lng: 2.35 }, "drag");
    assert.deepEqual(markerCalls.at(-1), [{ lat: CAIRO.lat, lng: CAIRO.lng }, { recenter: false }]);
    assert.equal(session.getState().draft?.latitude, CAIRO.lat, "valid pin retained");
  });

  it("a rejected move does not invalidate a lookup still in flight for the previous valid pin", async () => {
    const { session, calls } = setup();
    session.movePin(CAIRO, "drag");
    session.movePin({ lat: 48.85, lng: 2.35 }, "drag"); // rejected
    calls[0].resolve([streetResult("Cairo, Egypt", "Cairo St")]);
    await tick();
    assert.equal(session.getState().reverse.status, "ready");
  });

  it("accepts valid Egyptian positions, including the box edges, rounded to 7 decimals", () => {
    for (const ok of [CAIRO, { lat: 31.2001, lng: 29.9187 }, { lat: 24.0889, lng: 32.8998 }, { lat: 21.5, lng: 24.5 }, { lat: 32, lng: 37 }]) {
      const { session } = setup();
      session.movePin(ok, "drag");
      assert.equal(session.getState().notice, undefined);
      assert.equal(session.getState().draft?.latitude, ok.lat);
    }
    const { session } = setup();
    session.movePin({ lat: 30.123456789123, lng: 31.987654321987 }, "click");
    assert.equal(session.getState().draft?.latitude, 30.1234568);
    assert.equal(session.getState().draft?.longitude, 31.9876543);
  });

  it("a valid move clears an earlier notice", () => {
    const { session } = setup();
    session.movePin({ lat: 48.85, lng: 2.35 }, "drag");
    session.movePin(CAIRO, "drag");
    assert.equal(session.getState().notice, undefined);
  });
});

describe("4B session: keyboard moves and debounce", () => {
  it("center and nudge moves draw the marker themselves; drag and click do not (the map already moved it)", () => {
    const { session, markerCalls } = setup();
    session.movePin(CAIRO, "drag");
    session.movePin(CAIRO, "click");
    assert.equal(markerCalls.length, 0);
    session.movePin(CAIRO, "center");
    session.movePin(GIZA, "nudge");
    assert.deepEqual(markerCalls, [
      [{ lat: CAIRO.lat, lng: CAIRO.lng }, { recenter: false }],
      [{ lat: GIZA.lat, lng: GIZA.lng }, { recenter: true }],
    ]);
  });

  it("rapid nudges are debounced into a single reverse-geocode request", async () => {
    const { session, calls } = setup({ nudgeDebounceMs: 30 });
    session.movePin({ lat: 30.0, lng: 31.0 }, "nudge");
    session.movePin({ lat: 30.0001, lng: 31.0 }, "nudge");
    session.movePin({ lat: 30.0002, lng: 31.0 }, "nudge");
    assert.equal(calls.length, 0, "nothing sent while the customer is still nudging");
    await wait(90);
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].request, { location: { lat: 30.0002, lng: 31 } });
  });

  it("works without a marker attached (moves are simply not drawn)", () => {
    const geo = controllableGeocoder();
    const session = createPickerSession({ getGeocoder: () => geo.geocoder, nudgeDebounceMs: 0 });
    assert.doesNotThrow(() => session.movePin(CAIRO, "nudge"));
    assert.equal(session.getState().draft?.latitude, CAIRO.lat);
    const drawn: MarkerCall[] = [];
    session.attachMarker((...args) => drawn.push(args));
    session.movePin(GIZA, "center");
    assert.equal(drawn.length, 1);
    session.attachMarker(undefined);
    session.movePin(CAIRO, "center");
    assert.equal(drawn.length, 1, "detached after attachMarker(undefined)");
  });
});

describe("4B session: forward geocoding (address → pin)", () => {
  it("success: queries 'street, city' with an Egypt bias, moves the pin, zooms in, keeps typed text out of it", async () => {
    const { session, calls, markerCalls } = setup();
    const typed = { address: "  12   Tahrir St, Apt 5, floor 3 ", city: "Cairo" };
    const finding = session.findAddress(typed);
    assert.equal(session.getState().forward.status, "loading");
    assert.deepEqual(calls[0].request, { address: "12 Tahrir St, Apt 5, floor 3, Cairo", region: "EG" });

    calls[0].resolve([forwardResult(30.0381, 31.2117)]);
    await finding;

    const state = session.getState();
    assert.deepEqual(state.forward, { status: "found", approximate: false });
    assert.equal(state.draft?.latitude, 30.0381);
    assert.equal(state.draft?.formattedAddress, "12 Tahrir St, Dokki, Giza, Egypt");
    assert.deepEqual(markerCalls.at(-1), [{ lat: 30.0381, lng: 31.2117 }, { recenter: true, minZoom: FOUND_ADDRESS_ZOOM }]);
    assert.equal(state.reverse.status, "idle", "the customer's own text is the source: nothing to suggest back");
    assert.equal(typed.address, "  12   Tahrir St, Apt 5, floor 3 ", "the customer's input object is never modified");
    assert.equal(session.applySuggestion(), undefined, "forward lookups never produce replacement text");
  });

  it("approximate matches are flagged so the customer is asked to check the pin", async () => {
    for (const extra of [{ partial_match: true }, { geometry: { location: { lat: () => 30, lng: () => 31 }, location_type: "APPROXIMATE" } }]) {
      const { session, calls } = setup();
      const finding = session.findAddress({ address: "Tahrir", city: "Cairo" });
      calls[0].resolve([forwardResult(30.04, 31.23, extra)]);
      await finding;
      assert.deepEqual(session.getState().forward, { status: "found", approximate: true });
    }
  });

  it("works with an empty city (street only)", async () => {
    const { session, calls } = setup();
    const finding = session.findAddress({ address: "12 Tahrir St", city: "   " });
    assert.deepEqual(calls[0].request, { address: "12 Tahrir St", region: "EG" });
    calls[0].resolve([forwardResult(30.04, 31.23)]);
    await finding;
  });

  it("no result keeps the previous valid pin and moves nothing (never invents coordinates)", async () => {
    for (const respond of [
      (call: { reject(e: unknown): void; resolve(r: unknown[]): void }) => call.reject(zeroResultsError()),
      (call: { reject(e: unknown): void; resolve(r: unknown[]): void }) => call.resolve([]),
      (call: { reject(e: unknown): void; resolve(r: unknown[]): void }) => call.resolve([{ formatted_address: "x", place_id: "y" }]),
    ]) {
      const { session, calls, markerCalls } = setup();
      session.reset({ latitude: CAIRO.lat, longitude: CAIRO.lng });
      const finding = session.findAddress({ address: "Nowhere at all", city: "Cairo" });
      respond(calls[0]);
      await finding;
      assert.equal(session.getState().forward.status, "no-result");
      assert.equal(session.getState().draft?.latitude, CAIRO.lat);
      assert.equal(markerCalls.length, 0);
    }
  });

  it("a failure or timeout keeps the previous pin and reports an error", async () => {
    const failed = setup();
    failed.session.reset({ latitude: CAIRO.lat, longitude: CAIRO.lng });
    const finding = failed.session.findAddress({ address: "12 Tahrir St", city: "Cairo" });
    failed.calls[0].reject(new Error("OVER_QUERY_LIMIT"));
    await finding;
    assert.equal(failed.session.getState().forward.status, "error");
    assert.equal(failed.session.getState().draft?.latitude, CAIRO.lat);

    const hung = setup({ geocodeTimeoutMs: 20 });
    await hung.session.findAddress({ address: "12 Tahrir St", city: "Cairo" });
    assert.equal(hung.session.getState().forward.status, "error");
  });

  it("a result outside the existing delivery area is reported and does not move the pin", async () => {
    const { session, calls, markerCalls } = setup();
    session.reset({ latitude: CAIRO.lat, longitude: CAIRO.lng });
    const finding = session.findAddress({ address: "10 Downing Street", city: "London" });
    calls[0].resolve([forwardResult(51.5034, -0.1276)]);
    await finding;
    assert.equal(session.getState().forward.status, "outside-area");
    assert.equal(session.getState().draft?.latitude, CAIRO.lat);
    assert.equal(markerCalls.length, 0);
  });

  it("a non-finite coordinate from Google is an error, not a pin", async () => {
    const { session, calls } = setup();
    const finding = session.findAddress({ address: "12 Tahrir St", city: "Cairo" });
    calls[0].resolve([forwardResult(Number.NaN, 31)]);
    await finding;
    assert.equal(session.getState().forward.status, "error");
    assert.equal(session.getState().draft, undefined);
  });

  it(`too-short addresses (< ${MIN_FIND_ADDRESS_LENGTH} characters) make no request and ask for the street first`, async () => {
    const { session, calls } = setup();
    await session.findAddress({ address: " 123 ", city: "Cairo" });
    assert.equal(calls.length, 0);
    assert.equal(session.getState().forward.status, "needs-address");
    const finding = session.findAddress({ address: "12345", city: "" });
    assert.equal(calls.length, 1);
    calls[0].resolve([]);
    await finding;
  });

  it("moving the pin by hand clears an earlier 'found' / error status", async () => {
    const { session, calls } = setup();
    const finding = session.findAddress({ address: "12 Tahrir St", city: "Cairo" });
    calls[0].resolve([forwardResult(30.04, 31.23)]);
    await finding;
    session.movePin(GIZA, "drag");
    assert.equal(session.getState().forward.status, "idle");
  });
});

describe("4B geocoding helpers", () => {
  it("builds the query from street and city exactly as typed (whitespace-normalized only)", () => {
    assert.equal(buildForwardQuery({ address: " 5  Nile  St ", city: " Giza " }), "5 Nile St, Giza");
    assert.equal(buildForwardQuery({ address: "5 Nile St", city: "" }), "5 Nile St");
  });

  it("the suggested street line never includes city/governorate/postal code, and prefers results with a street", () => {
    const suggestion = pickAddressSuggestion([
      { formatted_address: "Dokki, Giza", place_id: "area", types: ["neighborhood"] },
      streetResult("12 Tahrir St, Dokki, Giza District, Giza Governorate 12311, Egypt", "Tahrir St", "12", "street"),
    ]);
    assert.deepEqual(suggestion, {
      formattedAddress: "12 Tahrir St, Dokki, Giza District, Giza Governorate 12311, Egypt",
      streetLine: "12 Tahrir St",
      placeId: "street",
    });
  });

  it("falls back to the formatted address when no street is known, and caps its length", () => {
    const long = "A".repeat(300);
    const suggestion = pickAddressSuggestion([{ formatted_address: long, place_id: "p", types: ["locality"] }]);
    assert.equal(suggestion?.streetLine.length, 200);
    assert.equal(pickAddressSuggestion([]), undefined);
    assert.equal(pickAddressSuggestion([{ formatted_address: "  ", place_id: "p" }]), undefined);
  });

  it("never sends invalid coordinates or a blank query to Google", async () => {
    const { geocoder, calls } = controllableGeocoder();
    assert.deepEqual(await reverseGeocode(geocoder, { lat: Number.NaN, lng: 31 }), { status: "error" });
    assert.deepEqual(await reverseGeocode(geocoder, { lat: 48.85, lng: 2.35 }), { status: "error" });
    assert.deepEqual(await forwardGeocode(geocoder, "   "), { status: "error" });
    assert.deepEqual(await reverseGeocode(undefined, CAIRO), { status: "error" });
    assert.equal(calls.length, 0);
  });
});

describe("4C session: forward lookup is bound to the text it was started for (race fix)", () => {
  const A = { address: "12 Tahrir St", city: "Cairo" };
  const B = { address: "7 Nile Corniche", city: "Cairo" };
  const A_POSITION = { lat: 30.0381, lng: 31.2117 };

  it("REGRESSION: start lookup for A, change the text to B, resolve the old A request: it cannot be accepted for B", async () => {
    const { session, calls, markerCalls } = setup();
    session.reset({ latitude: CAIRO.lat, longitude: CAIRO.lng }); // a previous valid pin exists
    session.setAddressText(A);

    const finding = session.findAddress(A);
    assert.equal(session.getState().forward.status, "loading");

    session.setAddressText(B); // the customer edits the street while the request is in flight
    assert.equal(session.getState().forward.status, "stale", "the in-flight lookup is invalidated immediately");

    calls[0].resolve([forwardResult(A_POSITION.lat, A_POSITION.lng)]); // the OLD request resolves late
    await finding;

    const state = session.getState();
    assert.equal(state.draft?.latitude, CAIRO.lat, "the previous valid pin is preserved");
    assert.equal(state.draft?.longitude, CAIRO.lng);
    assert.notEqual(state.forward.status, "found", "the old result is never accepted");
    assert.equal(markerCalls.length, 0, "the marker never moved to the old result");
    assert.equal(state.draft?.formattedAddress, undefined, "no metadata from the old lookup leaks into the draft");
  });

  it("a late FAILURE for the old text does not overwrite the stale notice or anything else either", async () => {
    const { session, calls } = setup();
    session.setAddressText(A);
    const finding = session.findAddress(A);
    session.setAddressText(B);
    calls[0].reject(new Error("network"));
    await finding;
    assert.equal(session.getState().forward.status, "stale");
  });

  it("changing only the CITY also invalidates the lookup (street and city stay synchronized)", async () => {
    const { session, calls, markerCalls } = setup();
    session.setAddressText(A);
    const finding = session.findAddress(A);
    session.setAddressText({ ...A, city: "Giza" });
    calls[0].resolve([forwardResult(A_POSITION.lat, A_POSITION.lng)]);
    await finding;
    assert.equal(session.getState().draft, undefined, "no pin was invented");
    assert.equal(session.getState().forward.status, "stale");
    assert.equal(markerCalls.length, 0);
  });

  it("harmless edits (case, spacing) do not invalidate the lookup", async () => {
    const { session, calls } = setup();
    session.setAddressText(A);
    const finding = session.findAddress(A);
    session.setAddressText({ address: "  12   TAHRIR st ", city: " cairo" });
    calls[0].resolve([forwardResult(A_POSITION.lat, A_POSITION.lng)]);
    await finding;
    assert.equal(session.getState().forward.status, "found");
  });

  it("SUCCESS: with the text unchanged the lookup lands, moves the marker and sets the pin", async () => {
    const { session, calls, markerCalls } = setup();
    session.setAddressText(A);
    const finding = session.findAddress(A);
    session.setAddressText(A); // the effect re-reporting identical text must not cancel anything
    calls[0].resolve([forwardResult(A_POSITION.lat, A_POSITION.lng)]);
    await finding;
    const state = session.getState();
    assert.deepEqual(state.forward, { status: "found", approximate: false });
    assert.equal(state.draft?.latitude, A_POSITION.lat);
    assert.equal(markerCalls.length, 1);
  });

  it("a result that ALREADY LANDED for A is undone if the text changes before it is confirmed (back to the previous pin)", async () => {
    const { session, calls, markerCalls } = setup();
    session.reset({ latitude: CAIRO.lat, longitude: CAIRO.lng });
    session.setAddressText(A);
    const finding = session.findAddress(A);
    calls[0].resolve([forwardResult(A_POSITION.lat, A_POSITION.lng)]);
    await finding;
    assert.equal(session.getState().draft?.latitude, A_POSITION.lat);

    session.setAddressText(B); // edit AFTER the pin moved but BEFORE the customer confirms

    const state = session.getState();
    assert.equal(state.draft?.latitude, CAIRO.lat, "the A result cannot be confirmed as the location of B");
    assert.equal(state.draft?.formattedAddress, undefined);
    assert.equal(state.forward.status, "stale");
    assert.deepEqual(markerCalls.at(-1), [{ lat: CAIRO.lat, lng: CAIRO.lng }, { recenter: false }], "marker returns to the previous pin");
  });

  it("if there was no previous pin, undoing the stale result leaves no pin at all (and hides the marker)", async () => {
    const { session, calls, markerCalls } = setup();
    session.setAddressText(A);
    const finding = session.findAddress(A);
    calls[0].resolve([forwardResult(A_POSITION.lat, A_POSITION.lng)]);
    await finding;
    session.setAddressText(B);
    assert.equal(session.getState().draft, undefined);
    assert.deepEqual(markerCalls.at(-1), [undefined, { recenter: false }]);
  });

  it("a pin the customer placed themselves is NOT undone by later text edits (their explicit choice stands)", async () => {
    const { session, calls } = setup();
    session.setAddressText(A);
    const finding = session.findAddress(A);
    calls[0].resolve([forwardResult(A_POSITION.lat, A_POSITION.lng)]);
    await finding;
    session.movePin(GIZA, "drag"); // the customer adjusts the looked-up pin by hand
    session.setAddressText(B);
    assert.equal(session.getState().draft?.latitude, GIZA.lat);
    assert.notEqual(session.getState().forward.status, "stale");
  });

  it("text edits never start a lookup and never alter the customer's text", async () => {
    const { session, calls } = setup();
    for (const text of [A, B, { address: "abc", city: "" }, A]) session.setAddressText(text);
    await tick();
    assert.equal(calls.length, 0, "no geocoding on keystrokes");
    assert.equal(session.getState().forward.status, "idle");
  });

  it("latest action wins still holds: a newer lookup for B supersedes an older one for A", async () => {
    const { session, calls } = setup();
    session.setAddressText(A);
    const first = session.findAddress(A);
    session.setAddressText(B);
    const second = session.findAddress(B);
    calls[1].resolve([forwardResult(30.02, 31.22)]);
    await second;
    calls[0].resolve([forwardResult(A_POSITION.lat, A_POSITION.lng)]);
    await first;
    const state = session.getState();
    assert.equal(state.draft?.latitude, 30.02, "only the lookup for the CURRENT text lands");
    assert.deepEqual(state.forward, { status: "found", approximate: false });
  });

  it("text edits do not disturb an in-flight REVERSE lookup (it belongs to the pin, not the text)", async () => {
    const { session, calls } = setup();
    session.movePin(CAIRO, "drag");
    session.setAddressText(A);
    session.setAddressText(B);
    calls[0].resolve([streetResult("Cairo address, Egypt", "Cairo St")]);
    await tick();
    assert.equal(session.getState().reverse.status, "ready");
  });

  it("reset() (a new sheet visit) forgets lookup origin, so old text edits cannot undo a pin from an earlier visit", async () => {
    const { session, calls } = setup();
    session.setAddressText(A);
    const finding = session.findAddress(A);
    calls[0].resolve([forwardResult(A_POSITION.lat, A_POSITION.lng)]);
    await finding;
    const confirmed = session.getState().draft;
    session.reset(confirmed); // reopen from the confirmed pin
    session.setAddressText(B);
    assert.equal(session.getState().draft?.latitude, A_POSITION.lat, "a confirmed pin is only withheld by the picker's own staleness check");
  });
});
