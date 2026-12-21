// Phase 4F: the map session and the address switch, together. Switching a checkout address re-creates the map
// picker (4E), which unmounts the old one, which calls `session.cancel()`. These tests drive the REAL picker
// session (fake geocoder, no browser) through that exact lifecycle to prove that nothing still in flight for
// the previous address can touch the next one. They do not run React or a browser: that the picker really
// unmounts is pinned by the structural assertions at the end, and interactive behavior stays a Phase 9 item.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { createPickerSession, type MarkerMove } from "../lib/maps/location-picker-session";
import { isPinStale, normalizeAddressText } from "../lib/maps/pin-address";
import { controllableGeocoder, forwardResult, streetResult, tick } from "./helpers/fake-google-maps";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");

type Marker = Parameters<MarkerMove>;
function picker(seed?: { latitude: number; longitude: number; formattedAddress?: string; placeId?: string }) {
  const geo = controllableGeocoder();
  const markerCalls: Marker[] = [];
  const session = createPickerSession({ getGeocoder: () => geo.geocoder, moveMarker: (...args) => markerCalls.push(args), nudgeDebounceMs: 0 });
  session.reset(seed);
  return { ...geo, session, markerCalls };
}

const CAIRO = { lat: 30.0444, lng: 31.2357 };
const GIZA = { lat: 30.0131, lng: 31.2089 };

describe("4F no stale geocoding result after switching addresses", () => {
  it("a reverse lookup still in flight for address A cannot produce anything after A's picker is cancelled", async () => {
    const a = picker({ latitude: CAIRO.lat, longitude: CAIRO.lng });
    a.session.movePin({ lat: 30.05, lng: 31.24 }, "drag");
    assert.equal(a.session.getState().reverse.status, "loading");
    a.session.cancel();                                      // what unmounting A's picker does
    a.calls[0].resolve([streetResult("99 Old Street, Cairo, Egypt", "Old Street", "99")]);
    await tick();
    assert.equal(a.session.getState().reverse.status === "ready", false, "the late result is discarded");
    assert.equal(a.session.applySuggestion(), undefined, "so there is nothing a stale click could apply");

    const b = picker({ latitude: GIZA.lat, longitude: GIZA.lng });   // the new picker for address B
    assert.equal(b.calls.length, 0, "switching performs no geocoding at all");
    assert.equal(b.session.getState().reverse.status, "idle");
    assert.deepEqual([b.session.getState().draft?.latitude, b.session.getState().draft?.longitude], [GIZA.lat, GIZA.lng]);
  });

  it("a forward lookup ('find on map') for A that resolves after the switch moves no marker and sets no pin", async () => {
    const a = picker();
    const lookup = a.session.findAddress({ address: "12 Tahrir St", city: "Cairo" });
    assert.equal(a.session.getState().forward.status, "loading");
    a.session.cancel();
    const markersBefore = a.markerCalls.length;
    a.calls[0].resolve([forwardResult(CAIRO.lat, CAIRO.lng, { formatted_address: "12 Tahrir St, Cairo, Egypt" })]);
    await lookup;
    await tick();
    assert.equal(a.markerCalls.length, markersBefore, "no marker was moved by the stale result");
    assert.equal(a.session.getState().draft, undefined, "no pin appeared");
    assert.notEqual(a.session.getState().forward.status, "found");
  });

  it("A -> B -> C -> A: each active session holds exactly its own address's pin, whatever was in flight before", async () => {
    const pins = {
      A: { latitude: CAIRO.lat, longitude: CAIRO.lng, placeId: "a" },
      B: undefined,
      C: { latitude: GIZA.lat, longitude: GIZA.lng, placeId: "c" },
    };
    let active = picker(pins.A);
    const stale: ReturnType<typeof picker>[] = [];
    for (const choice of ["B", "C", "A"] as const) {
      active.session.movePin({ lat: 30.1, lng: 31.3 }, "click");   // a lookup is in flight when the customer switches
      active.session.cancel();
      stale.push(active);
      active = picker(pins[choice]);
      const draft = active.session.getState().draft;
      const expected = pins[choice];
      assert.equal(draft?.latitude, expected?.latitude, `${choice} latitude`);
      assert.equal(draft?.placeId, expected?.placeId, `${choice} placeId`);
    }
    for (const old of stale) old.calls.forEach((call) => call.resolve([streetResult("Late Street, Cairo, Egypt", "Late Street")]));
    await tick();
    assert.equal(active.session.getState().draft?.placeId, "a", "late results from three earlier pickers changed nothing");
    assert.equal(active.session.getState().reverse.status, "idle");
    for (const old of stale) assert.notEqual(old.session.getState().reverse.status, "ready");
  });
});

describe("4F pin invalidation after street or city edits (4B rule) holds for the newly selected address", () => {
  it("the pin snapshot is taken against the selected address's text, so B's snapshot can never validate A's text", () => {
    const A = { address: "12 Tahrir St", city: "Cairo" };
    const B = { address: "77 Work Road", city: "Giza" };
    const snapshotB = normalizeAddressText(B);
    assert.equal(isPinStale(snapshotB, B), false);
    assert.equal(isPinStale(snapshotB, A), true, "a pin confirmed for B is withheld if the form shows A");
    for (const edit of [{ ...B, address: "78 Work Road" }, { ...B, city: "Cairo" }, { address: "", city: "" }]) assert.equal(isPinStale(snapshotB, edit), true);
    assert.equal(isPinStale(snapshotB, { address: "  77   WORK road", city: " giza " }), false, "harmless edits keep it");
  });
});

describe("4F the real picker and form are wired so those guarantees apply", () => {
  const picker = read("components/checkout/location-picker.tsx");
  const form = read("components/checkout/checkout-form.tsx");

  it("unmounting the picker cancels its session, and the picker is re-created on every selection change", () => {
    assert.match(picker, /useEffect\(\(\) => \(\) => session\.cancel\(\), \[session\]\);/);
    assert.match(form, /<LocationPicker\s+key=\{pickerSeed\.epoch\}/);
    assert.match(form, /epoch: current\.epoch \+ 1/);
  });

  it("the picker writes into the form only from the customer's own clicks, never from an async geocoding result", () => {
    assert.equal([...picker.matchAll(/onApplyAddress\(/g)].length, 2, "exactly two call sites: apply and undo");
    assert.ok(picker.includes("onApplyAddress(text)"));
    assert.ok(picker.includes("onApplyAddress(undoText)"));
    // Both calls sit inside synchronous event handlers (apply / undo), not inside `await` continuations.
    for (const snippet of ["const text = session.applySuggestion();", "onApplyAddress(undoText);"]) {
      const at = picker.indexOf(snippet);
      assert.ok(at > 0, snippet);
      const handler = picker.slice(Math.max(0, at - 220), at + 160);
      assert.equal(/await /.test(handler), false, `no await around ${snippet}`);
    }
  });

  it("only a pin confirmed for the CURRENT street and city is submitted", () => {
    assert.match(picker, /const stale = confirmed \? isPinStale\(confirmed\.snapshot, addressText\) : false;/);
    assert.match(picker, /const submitted = confirmed && !stale \? confirmed\.location : undefined;/);
  });
});
