/**
 * Test doubles for the Google Maps JS API surface used by the picker.
 * No real key, network or DOM is involved. Counts constructor calls so tests
 * can prove a Map is never rebuilt, and records every listener so tests can
 * prove cleanup.
 */

export type LatLngLike = { lat(): number; lng(): number };
export const latLng = (lat: number, lng: number): LatLngLike => ({ lat: () => lat, lng: () => lng });

type Handler = (event?: unknown) => void;

class Emitter {
  readonly listeners = new Map<string, Set<Handler>>();
  removedCount = 0;

  addListener(name: string, handler: Handler) {
    const set = this.listeners.get(name) ?? new Set<Handler>();
    set.add(handler);
    this.listeners.set(name, set);
    return { remove: () => { if (set.delete(handler)) this.removedCount += 1; } };
  }

  fire(name: string, event?: unknown) {
    for (const handler of [...(this.listeners.get(name) ?? [])]) handler(event);
  }

  listenerCount(name: string) {
    return this.listeners.get(name)?.size ?? 0;
  }
}

export class FakeMap extends Emitter {
  center: { lat: number; lng: number };
  zoom: number;
  panToCalls: { lat: number; lng: number }[] = [];
  setZoomCalls: number[] = [];
  setCenterCalls = 0;

  constructor(public element: unknown, public options: Record<string, unknown>) {
    super();
    this.center = options.center as { lat: number; lng: number };
    this.zoom = options.zoom as number;
  }
  setCenter(position: { lat: number; lng: number }) { this.center = position; this.setCenterCalls += 1; }
  panTo(position: { lat: number; lng: number }) { this.center = position; this.panToCalls.push(position); }
  getCenter() { return latLng(this.center.lat, this.center.lng); }
  setZoom(zoom: number) { this.zoom = zoom; this.setZoomCalls.push(zoom); }
  getZoom() { return this.zoom; }
}

export class FakeMarker extends Emitter {
  position: { lat: number; lng: number };
  visible: boolean;
  map: unknown;
  setPositionCalls = 0;

  constructor(public options: Record<string, unknown>) {
    super();
    this.position = options.position as { lat: number; lng: number };
    this.visible = options.visible !== false;
    this.map = options.map;
  }
  getPosition() { return latLng(this.position.lat, this.position.lng); }
  setPosition(position: { lat: number; lng: number }) { this.position = position; this.setPositionCalls += 1; }
  setVisible(visible: boolean) { this.visible = visible; }
  setMap(map: unknown) { this.map = map; }
  /** Simulates the customer dragging the marker to a new spot and releasing it. */
  dragTo(lat: number, lng: number) { this.position = { lat, lng }; this.fire("dragend"); }
}

export function fakeMapsNamespace() {
  const maps: FakeMap[] = [];
  const markers: FakeMarker[] = [];
  const namespace = {
    Map: function (element: unknown, options: Record<string, unknown>) {
      const instance = new FakeMap(element, options);
      maps.push(instance);
      return instance;
    },
    Marker: function (options: Record<string, unknown>) {
      const instance = new FakeMarker(options);
      markers.push(instance);
      return instance;
    },
    Geocoder: function () { return { geocode: async () => ({ results: [] }) }; },
  } as unknown as GoogleMapsNamespace;
  return { namespace, maps, markers };
}

export function fakeContainer() {
  const state = { cleared: 0 };
  const element = { replaceChildren: () => { state.cleared += 1; } } as unknown as HTMLElement;
  return { element, state };
}

/** A geocoder whose responses the test resolves, in any order it likes. */
export type PendingGeocode = {
  request: Record<string, unknown>;
  resolve(results: unknown[]): void;
  reject(error: unknown): void;
};

export function controllableGeocoder() {
  const calls: PendingGeocode[] = [];
  const geocoder = {
    geocode: (request: Record<string, unknown>) =>
      new Promise<{ results: unknown[] }>((resolve, reject) => {
        calls.push({
          request,
          resolve: (results) => resolve({ results }),
          reject,
        });
      }),
  };
  return { geocoder: geocoder as unknown as Pick<GoogleGeocoder, "geocode">, calls };
}

export const streetResult = (formatted: string, route: string, number?: string, placeId = "place-1") => ({
  formatted_address: formatted,
  place_id: placeId,
  types: ["street_address"],
  address_components: [
    ...(number ? [{ long_name: number, short_name: number, types: ["street_number"] }] : []),
    { long_name: route, short_name: route, types: ["route"] },
  ],
});

export const forwardResult = (lat: number, lng: number, extra: Record<string, unknown> = {}) => ({
  formatted_address: "12 Tahrir St, Dokki, Giza, Egypt",
  place_id: "forward-place",
  geometry: { location: latLng(lat, lng), location_type: "ROOFTOP" },
  ...extra,
});

export const zeroResultsError = () => Object.assign(new Error("ZERO_RESULTS"), { code: "ZERO_RESULTS" });
export const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
export const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
