import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createMapPickerController, DEFAULT_MAP_ZOOM, type PinSource } from "../lib/maps/map-picker-controller";
import { fakeContainer, fakeMapsNamespace, latLng } from "./helpers/fake-google-maps";

const CAIRO = { lat: 30.0444, lng: 31.2357 };

function setup(options: { initialPin?: { lat: number; lng: number } } = {}) {
  const fake = fakeMapsNamespace();
  const container = fakeContainer();
  const pins: { position: { lat: number; lng: number }; source: PinSource }[] = [];
  const controller = createMapPickerController(fake.namespace, container.element, {
    center: options.initialPin ?? CAIRO,
    initialPin: options.initialPin,
    labels: { markerTitle: "Delivery location pin" },
    onUserPin: (position, source) => pins.push({ position, source }),
  });
  return { ...fake, container, controller, pins };
}

describe("4B map controller: one stable Map and Marker", () => {
  it("constructs exactly one Map and one Marker, with an accessible marker title", () => {
    const { maps, markers } = setup();
    assert.equal(maps.length, 1);
    assert.equal(markers.length, 1);
    assert.equal(markers[0].options.title, "Delivery location pin");
    assert.equal(markers[0].options.draggable, true);
    assert.equal(maps[0].zoom, DEFAULT_MAP_ZOOM);
    assert.equal(maps[0].options.keyboardShortcuts, true);
  });

  it("hides the marker until a pin is placed when there is no initial pin", () => {
    const { markers, controller } = setup();
    assert.equal(markers[0].visible, false);
    assert.equal(controller.getPin(), undefined);
    controller.setPin({ lat: 30.05, lng: 31.24 });
    assert.equal(markers[0].visible, true);
    assert.deepEqual(controller.getPin(), { lat: 30.05, lng: 31.24 });
  });

  it("shows the marker immediately when starting from a confirmed pin", () => {
    const { markers, controller } = setup({ initialPin: { lat: 31.2, lng: 29.9 } });
    assert.equal(markers[0].visible, true);
    assert.deepEqual(controller.getPin(), { lat: 31.2, lng: 29.9 });
  });

  it("updates the marker position WITHOUT constructing a new Map or Marker", () => {
    const { maps, markers, controller } = setup({ initialPin: CAIRO });
    for (let i = 0; i < 25; i += 1) controller.setPin({ lat: 30 + i / 1000, lng: 31 + i / 1000 });
    assert.equal(maps.length, 1);
    assert.equal(markers.length, 1);
    assert.equal(markers[0].setPositionCalls, 25);
    assert.deepEqual(controller.getPin(), { lat: 30.024, lng: 31.024 });
  });

  it("dragging reports each position and never rebuilds the map or touches zoom/camera", () => {
    const { maps, markers, pins, controller } = setup({ initialPin: CAIRO });
    maps[0].zoom = 18; // customer zoomed in before dragging
    const centerBefore = { ...maps[0].center };

    markers[0].dragTo(30.06, 31.25);
    markers[0].dragTo(30.07, 31.26);
    markers[0].dragTo(30.08, 31.27);

    assert.equal(maps.length, 1, "no new Map after drags");
    assert.equal(markers.length, 1, "no new Marker after drags");
    assert.equal(maps[0].zoom, 18, "zoom preserved");
    assert.deepEqual(maps[0].center, centerBefore, "camera preserved");
    assert.equal(maps[0].setZoomCalls.length, 0);
    assert.equal(maps[0].panToCalls.length, 0);
    assert.deepEqual(pins.map((pin) => pin.source), ["drag", "drag", "drag"]);
    assert.deepEqual(pins[2].position, { lat: 30.08, lng: 31.27 });
    assert.deepEqual(controller.getPin(), { lat: 30.08, lng: 31.27 });
  });

  it("a click/tap places and shows the pin and reports it as a click", () => {
    const { maps, markers, pins } = setup();
    maps[0].fire("click", { latLng: latLng(30.01, 31.2) });
    assert.equal(markers[0].visible, true);
    assert.deepEqual(markers[0].position, { lat: 30.01, lng: 31.2 });
    assert.deepEqual(pins, [{ position: { lat: 30.01, lng: 31.2 }, source: "click" }]);
  });

  it("ignores a click event without coordinates", () => {
    const { maps, pins } = setup();
    maps[0].fire("click", {});
    maps[0].fire("click", { latLng: null });
    assert.equal(pins.length, 0);
  });

  it("programmatic setPin never reports a user move", () => {
    const { pins, controller } = setup();
    controller.setPin({ lat: 30.1, lng: 31.3 });
    assert.equal(pins.length, 0);
  });

  it("setPin can recenter and zoom IN, but never zooms out", () => {
    const { maps, controller } = setup({ initialPin: CAIRO });
    controller.setPin({ lat: 30.1, lng: 31.3 }, { recenter: true, minZoom: 17 });
    assert.deepEqual(maps[0].panToCalls, [{ lat: 30.1, lng: 31.3 }]);
    assert.equal(maps[0].zoom, 17);

    maps[0].zoom = 19;
    controller.setPin({ lat: 30.11, lng: 31.31 }, { recenter: true, minZoom: 17 });
    assert.equal(maps[0].zoom, 19, "an already closer zoom is kept");
    assert.deepEqual(maps[0].setZoomCalls, [17]);
  });

  it("without recenter the camera is left alone", () => {
    const { maps, controller } = setup({ initialPin: CAIRO });
    controller.setPin({ lat: 30.2, lng: 31.4 });
    assert.equal(maps[0].panToCalls.length, 0);
  });

  it("setPin(undefined) hides the marker again", () => {
    const { markers, controller } = setup({ initialPin: CAIRO });
    controller.setPin(undefined);
    assert.equal(markers[0].visible, false);
    assert.equal(controller.getPin(), undefined);
  });

  it("exposes the camera for keyboard actions (map center and zoom)", () => {
    const { maps, controller } = setup();
    maps[0].zoom = 16;
    maps[0].center = { lat: 30.5, lng: 31.5 };
    assert.deepEqual(controller.getMapCenter(), { lat: 30.5, lng: 31.5 });
    assert.equal(controller.getZoom(), 16);
  });
});

describe("4B map controller: cleanup and duplicate prevention", () => {
  it("destroy removes every listener and detaches the marker", () => {
    const { maps, markers, pins, controller } = setup({ initialPin: CAIRO });
    assert.equal(markers[0].listenerCount("dragend"), 1);
    assert.equal(maps[0].listenerCount("click"), 1);

    controller.destroy();

    assert.equal(markers[0].listenerCount("dragend"), 0);
    assert.equal(maps[0].listenerCount("click"), 0);
    assert.equal(markers[0].removedCount, 1);
    assert.equal(maps[0].removedCount, 1);
    assert.equal(markers[0].map, null);

    // Late events from Google after teardown are ignored.
    markers[0].dragTo(30.5, 31.5);
    maps[0].fire("click", { latLng: latLng(30.4, 31.4) });
    assert.equal(pins.length, 0);
  });

  it("destroy is idempotent and later calls are harmless", () => {
    const { markers, controller } = setup({ initialPin: CAIRO });
    controller.destroy();
    assert.doesNotThrow(() => controller.destroy());
    assert.doesNotThrow(() => controller.setPin({ lat: 30, lng: 31 }));
    assert.equal(markers[0].setPositionCalls, 0, "no marker updates after destroy");
    assert.equal(controller.getPin(), undefined);
    assert.equal(controller.getMapCenter(), undefined);
    assert.equal(controller.getZoom(), undefined);
  });

  it("creating a second controller on the same element destroys the first (no duplicate maps on one element)", () => {
    const fake = fakeMapsNamespace();
    const container = fakeContainer();
    const seen: string[] = [];
    const make = (label: string) =>
      createMapPickerController(fake.namespace, container.element, {
        center: CAIRO,
        initialPin: CAIRO,
        labels: { markerTitle: "pin" },
        onUserPin: () => seen.push(label),
      });

    make("first");
    make("second");

    assert.equal(fake.maps.length, 2, "a fresh Map replaces the old one");
    assert.equal(container.state.cleared, 2, "the element was cleared before each build");
    // The first controller's listeners are gone; only the second reacts.
    assert.equal(fake.markers[0].listenerCount("dragend"), 0);
    assert.equal(fake.markers[1].listenerCount("dragend"), 1);
    assert.equal(fake.markers[0].map, null);
    fake.markers[0].dragTo(30.3, 31.3);
    fake.markers[1].dragTo(30.4, 31.4);
    assert.deepEqual(seen, ["second"]);
  });

  it("destroying an outdated controller does not tear down its replacement", () => {
    const fake = fakeMapsNamespace();
    const container = fakeContainer();
    const options = { center: CAIRO, initialPin: CAIRO, labels: { markerTitle: "pin" }, onUserPin: () => undefined };
    const first = createMapPickerController(fake.namespace, container.element, options);
    const second = createMapPickerController(fake.namespace, container.element, options);
    first.destroy();
    assert.equal(fake.markers[1].listenerCount("dragend"), 1, "replacement still live");
    assert.deepEqual(second.getPin(), CAIRO);
    // And a third build still replaces the live one exactly once.
    createMapPickerController(fake.namespace, container.element, options);
    assert.equal(fake.markers[1].listenerCount("dragend"), 0);
  });

  it("different elements are independent", () => {
    const fake = fakeMapsNamespace();
    const a = fakeContainer();
    const b = fakeContainer();
    const options = { center: CAIRO, initialPin: CAIRO, labels: { markerTitle: "pin" }, onUserPin: () => undefined };
    createMapPickerController(fake.namespace, a.element, options);
    createMapPickerController(fake.namespace, b.element, options);
    assert.equal(fake.markers[0].listenerCount("dragend"), 1);
    assert.equal(fake.markers[1].listenerCount("dragend"), 1);
  });

  it("a Map constructor that throws propagates, so the caller can show the fallback", () => {
    const fake = fakeMapsNamespace();
    const container = fakeContainer();
    const throwing = {
      ...fake.namespace,
      Map: function () { throw new Error("sdk broke"); },
    } as unknown as GoogleMapsNamespace;
    assert.throws(
      () => createMapPickerController(throwing, container.element, {
        center: CAIRO, labels: { markerTitle: "pin" }, onUserPin: () => undefined,
      }),
      /sdk broke/,
    );
  });
});
