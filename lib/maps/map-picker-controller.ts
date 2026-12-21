import type { PinPosition } from "@/lib/maps/coordinates";

/**
 * Owns exactly one Google `Map` and one `Marker` for the checkout picker
 * (Phase 4B).
 *
 * Why this is a separate, framework-free module: the previous picker built the
 * map inside a React effect that depended on the draft position, so every pin
 * move tore the map down and created another one (flicker, zoom reset, leaked
 * instances). Here construction happens once per `createMapPickerController`
 * call; everything afterwards is imperative (`setPin`) and never constructs
 * anything. React only decides WHEN to create and destroy the controller
 * (sheet open + SDK ready), never what position it shows.
 *
 * The marker is the legacy `google.maps.Marker`. See docs/google-maps-setup.md
 * ("Marker technology decision") for why, and for the AdvancedMarkerElement
 * migration plan. The marker is only touched through this module, so a
 * migration is a change to this file alone.
 */

export type PinSource = "drag" | "click";

export type MapPickerControllerOptions = {
  /** Initial camera. */
  center: PinPosition;
  /** If set, the pin starts here; otherwise it is hidden until first placed. */
  initialPin?: PinPosition;
  zoom?: number;
  labels: { markerTitle: string };
  /** The customer moved the pin with the pointer (drag end, or a click/tap on the map). */
  onUserPin: (position: PinPosition, source: PinSource) => void;
};

export type SetPinOptions = {
  /** Pan the camera to the pin. */
  recenter?: boolean;
  /** Zoom in to at least this level (never zooms out). */
  minZoom?: number;
};

export type MapPickerController = {
  /** Moves (or with `undefined`, hides) the pin. Never constructs anything, never fires `onUserPin`. */
  setPin(position: PinPosition | undefined, options?: SetPinOptions): void;
  getPin(): PinPosition | undefined;
  getMapCenter(): PinPosition | undefined;
  getZoom(): number | undefined;
  /** Removes every listener and releases the Google objects. Safe to call twice. */
  destroy(): void;
};

export const DEFAULT_MAP_ZOOM = 15;

// One live controller per DOM element, so re-running an effect (React strict
// mode, a retry, a fast close/open) can never leave two maps in one container.
const activeControllers = new WeakMap<HTMLElement, MapPickerController>();

function toPosition(latLng: GoogleLatLng | null | undefined): PinPosition | undefined {
  if (!latLng) return undefined;
  return { lat: latLng.lat(), lng: latLng.lng() };
}

export function createMapPickerController(
  maps: GoogleMapsNamespace,
  container: HTMLElement,
  options: MapPickerControllerOptions,
): MapPickerController {
  // Tear down any previous map on this element first.
  activeControllers.get(container)?.destroy();
  container.replaceChildren?.();

  const map = new maps.Map(container, {
    center: { lat: options.center.lat, lng: options.center.lng },
    zoom: options.zoom ?? DEFAULT_MAP_ZOOM,
    streetViewControl: false,
    mapTypeControl: false,
    fullscreenControl: false,
    // Keyboard panning/zooming stays on; the picker adds explicit buttons because
    // the marker itself cannot be dragged with a keyboard.
    keyboardShortcuts: true,
    clickableIcons: false,
  });

  const start = options.initialPin ?? options.center;
  const marker = new maps.Marker({
    map,
    position: { lat: start.lat, lng: start.lng },
    draggable: true,
    title: options.labels.markerTitle,
    visible: options.initialPin !== undefined,
  });

  let destroyed = false;
  let pinned = options.initialPin !== undefined;

  const dragListener = marker.addListener("dragend", () => {
    if (destroyed) return;
    const position = toPosition(marker.getPosition());
    if (!position) return;
    pinned = true;
    options.onUserPin(position, "drag");
  });

  const clickListener = map.addListener("click", (event) => {
    if (destroyed) return;
    const position = toPosition(event.latLng);
    if (!position) return;
    // Show the pin where the customer tapped; the owner may still reject it
    // (e.g. outside the delivery area) and move it back with `setPin`.
    marker.setPosition(position);
    marker.setVisible(true);
    pinned = true;
    options.onUserPin(position, "click");
  });

  const controller: MapPickerController = {
    setPin(position, setOptions = {}) {
      if (destroyed) return;
      if (!position) {
        marker.setVisible(false);
        pinned = false;
        return;
      }
      marker.setPosition({ lat: position.lat, lng: position.lng });
      marker.setVisible(true);
      pinned = true;
      if (setOptions.recenter) map.panTo({ lat: position.lat, lng: position.lng });
      if (setOptions.minZoom !== undefined && (map.getZoom() ?? 0) < setOptions.minZoom) {
        map.setZoom(setOptions.minZoom);
      }
    },
    getPin: () => (destroyed || !pinned ? undefined : toPosition(marker.getPosition())),
    getMapCenter: () => (destroyed ? undefined : toPosition(map.getCenter())),
    getZoom: () => (destroyed ? undefined : map.getZoom()),
    destroy() {
      if (destroyed) return;
      destroyed = true;
      dragListener.remove();
      clickListener.remove();
      marker.setMap(null);
      if (activeControllers.get(container) === controller) activeControllers.delete(container);
    },
  };

  activeControllers.set(container, controller);
  return controller;
}
