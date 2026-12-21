import type { ShippingLocation } from "@/lib/validators";
import { checkCoordinatePair, type PinPosition } from "@/lib/maps/coordinates";
import { normalizeAddressText, type AddressText } from "@/lib/maps/pin-address";
import {
  buildForwardQuery,
  forwardGeocode,
  reverseGeocode,
  type AddressSuggestion,
  type GeocoderLike,
} from "@/lib/maps/geocoding";

/**
 * State machine behind the checkout map sheet (Phase 4B).
 *
 * It holds the DRAFT pin and the geocoding results for it. It knows nothing
 * about React or Google: the owner injects the geocoder and a callback to move
 * the marker, which is what makes every rule below unit-testable with fakes.
 *
 * Rules enforced here:
 * - Latest action wins. Every user action takes a new sequence number; a
 *   geocoding response that arrives after a newer action is discarded, so an
 *   older reverse-geocode can never overwrite a newer pin (or a forward lookup).
 * - Coordinates are validated before they are used, geocoded or stored. An
 *   invalid or out-of-area position is rejected and the marker is moved back.
 * - Geocoding failures never remove the pin and never touch the written
 *   address: the draft keeps its coordinates and the failure is just a status.
 * - A suggested address is only ever PROPOSED. Text changes only through
 *   `applySuggestion()`, which the owner calls on an explicit customer action.
 * - No request is made for the initial position, only for customer actions.
 * - An address lookup belongs to the street and city it was STARTED with
 *   (Phase 4C). If either changes before the result arrives, the result is
 *   discarded; if it changes after the pin was moved by a lookup but before the
 *   customer confirmed, the pin goes back to the previous valid one. A result
 *   for address A can therefore never be confirmed as the location of address B.
 *   The owner keeps the session informed with `setAddressText`.
 */

export type PickerNotice = "outside-area" | "invalid-position";

export type ReverseState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; suggestion: AddressSuggestion; applied: boolean }
  | { status: "no-result" }
  | { status: "error" };

export type ForwardState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "found"; approximate: boolean }
  | { status: "needs-address" }
  | { status: "no-result" }
  | { status: "outside-area" }
  | { status: "error" }
  /** The street or city changed, so an in-flight or just-applied lookup was discarded. */
  | { status: "stale" };

export type PickerSessionState = {
  draft?: ShippingLocation;
  notice?: PickerNotice;
  reverse: ReverseState;
  forward: ForwardState;
};

export type PinMoveSource = "drag" | "click" | "nudge" | "center";

export type MarkerMove = (
  position: PinPosition | undefined,
  options: { recenter: boolean; minZoom?: number },
) => void;

export type PickerSessionOptions = {
  /** Lazily creates the geocoder; may throw if the SDK is unavailable. */
  getGeocoder: () => GeocoderLike | undefined;
  /**
   * Move (or hide) the marker. Called for keyboard moves, forward lookups and
   * rejected moves. Usually attached later with `attachMarker` once the map
   * exists; moves requested while nothing is attached are simply not drawn
   * (the draft state is still updated, and a new map starts from the draft).
   */
  moveMarker?: MarkerMove;
  /** Delay before reverse geocoding after rapid nudges. Drags/clicks are immediate. */
  nudgeDebounceMs?: number;
  geocodeTimeoutMs?: number;
};

/** Mirrors `shippingAddressSchema.address.min(5)`: shorter text is not a searchable street address. */
export const MIN_FIND_ADDRESS_LENGTH = 5;
export const FOUND_ADDRESS_ZOOM = 17;

const IDLE: PickerSessionState = { reverse: { status: "idle" }, forward: { status: "idle" } };

function roundCoordinate(value: number): number {
  return Math.round(value * 1e7) / 1e7;
}

export function createPickerSession(options: PickerSessionOptions) {
  let state: PickerSessionState = IDLE;
  let sequence = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let geocoder: GeocoderLike | undefined;
  /** Normalized street+city as of the most recent `findAddress` / `setAddressText`. */
  let currentText: string | undefined;
  /** The one forward lookup allowed to land, and the text it was started for. */
  let pendingForward: { mine: number; text: string } | undefined;
  /** Set while the draft pin came from a lookup, so it can be undone if the text changes. */
  let forwardOrigin: { text: string; previousDraft?: ShippingLocation } | undefined;
  const listeners = new Set<() => void>();

  const nudgeDebounceMs = options.nudgeDebounceMs ?? 600;
  let moveMarker: MarkerMove | undefined = options.moveMarker;

  function set(next: PickerSessionState) {
    state = next;
    for (const listener of [...listeners]) listener();
  }

  function patch(update: Partial<PickerSessionState>) {
    set({ ...state, ...update });
  }

  /** Starts a new "latest action" and invalidates everything still in flight. */
  function begin(): number {
    sequence += 1;
    pendingForward = undefined;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    return sequence;
  }

  function getGeocoder(): GeocoderLike | undefined {
    if (geocoder) return geocoder;
    try {
      geocoder = options.getGeocoder();
    } catch {
      geocoder = undefined;
    }
    return geocoder;
  }

  async function runReverse(mine: number, position: PinPosition) {
    const outcome = await reverseGeocode(getGeocoder(), position, options.geocodeTimeoutMs);
    if (mine !== sequence) return; // a newer action superseded this response
    if (outcome.status === "ok") {
      const draft = state.draft ? { ...state.draft, formattedAddress: outcome.suggestion.formattedAddress, placeId: outcome.suggestion.placeId } : state.draft;
      set({ ...state, draft, reverse: { status: "ready", suggestion: outcome.suggestion, applied: false } });
    } else {
      patch({ reverse: { status: outcome.status } });
    }
  }

  return {
    getState: () => state,

    /** Connects (or with `undefined`, disconnects) the live map's marker. */
    attachMarker(move: MarkerMove | undefined) {
      moveMarker = move;
    },

    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },

    /** Start of a sheet visit: begin from the already-confirmed pin (if any). No request is made. */
    reset(initial?: ShippingLocation) {
      begin();
      forwardOrigin = undefined;
      set(initial ? { ...IDLE, draft: initial } : IDLE);
    },

    /** Sheet closed or component unmounted: drop everything in flight, keep the state. */
    cancel() {
      begin();
    },

    /** The customer moved the pin (or asked for it to be placed). */
    movePin(position: PinPosition, source: PinMoveSource) {
      const check = checkCoordinatePair(position.lat, position.lng);

      if (!check.ok) {
        // Reject WITHOUT starting a new action, so a lookup still in flight for
        // the previous valid pin is not invalidated. Put the marker back where
        // it was (or hide it if there was no valid pin) and keep everything else.
        const previous = state.draft ? { lat: state.draft.latitude, lng: state.draft.longitude } : undefined;
        moveMarker?.(previous, { recenter: false });
        set({ ...state, notice: check.reason === "outside-area" ? "outside-area" : "invalid-position" });
        return;
      }

      const mine = begin();
      forwardOrigin = undefined; // an explicit pin is the customer's own choice, not a lookup result
      const next: PinPosition = { lat: roundCoordinate(check.position.lat), lng: roundCoordinate(check.position.lng) };
      // Keyboard-style moves are not performed by the map itself, so move the marker.
      if (source === "nudge" || source === "center") moveMarker?.(next, { recenter: source === "nudge" });

      set({
        draft: { latitude: next.lat, longitude: next.lng },
        notice: undefined,
        reverse: { status: "loading" },
        forward: { status: "idle" },
      });

      if (source === "nudge" && nudgeDebounceMs > 0) {
        timer = setTimeout(() => {
          timer = undefined;
          void runReverse(mine, next);
        }, nudgeDebounceMs);
      } else {
        void runReverse(mine, next);
      }
    },

    /**
     * The owner reports the street and city currently in the form. Called
     * whenever either changes (never to trigger a lookup). If text changed
     * under a lookup that is still running, that lookup is discarded; if it
     * changed under a pin that a lookup placed and the customer has not yet
     * confirmed, the pin returns to the previous valid one. The customer's
     * written text is never touched.
     */
    setAddressText(text: AddressText) {
      const normalized = normalizeAddressText(text);
      if (currentText === normalized) return;
      currentText = normalized;

      if (pendingForward && pendingForward.text !== normalized) {
        pendingForward = undefined; // its result will be ignored when it arrives
        if (state.forward.status === "loading") patch({ forward: { status: "stale" } });
      }

      if (forwardOrigin && forwardOrigin.text !== normalized) {
        const previous = forwardOrigin.previousDraft;
        forwardOrigin = undefined;
        moveMarker?.(previous ? { lat: previous.latitude, lng: previous.longitude } : undefined, { recenter: false });
        set({ ...state, draft: previous, notice: undefined, reverse: { status: "idle" }, forward: { status: "stale" } });
      }
    },

    /** "Find address on the map": explicit, never per keystroke. */
    async findAddress(input: AddressText) {
      const mine = begin();
      forwardOrigin = undefined;
      const startedFor = normalizeAddressText(input);
      currentText = startedFor;

      if (input.address.trim().length < MIN_FIND_ADDRESS_LENGTH) {
        set({ ...state, notice: undefined, reverse: { status: "idle" }, forward: { status: "needs-address" } });
        return;
      }

      pendingForward = { mine, text: startedFor };
      set({ ...state, notice: undefined, reverse: { status: "idle" }, forward: { status: "loading" } });
      const outcome = await forwardGeocode(getGeocoder(), buildForwardQuery(input), options.geocodeTimeoutMs);

      // Only the newest lookup, for the text it was started with, may land.
      if (mine !== sequence || pendingForward?.mine !== mine || pendingForward.text !== startedFor || currentText !== startedFor) return;
      pendingForward = undefined;

      if (outcome.status !== "ok") {
        // Keep the previous valid pin untouched; only report the failure.
        patch({ forward: { status: outcome.status } });
        return;
      }

      const position = { lat: roundCoordinate(outcome.position.lat), lng: roundCoordinate(outcome.position.lng) };
      forwardOrigin = { text: startedFor, previousDraft: state.draft };
      moveMarker?.(position, { recenter: true, minZoom: FOUND_ADDRESS_ZOOM });
      set({
        draft: {
          latitude: position.lat,
          longitude: position.lng,
          formattedAddress: outcome.formattedAddress,
          placeId: outcome.placeId,
        },
        notice: undefined,
        reverse: { status: "idle" },
        forward: { status: "found", approximate: outcome.approximate },
      });
    },

    /** The customer chose "Keep what I typed": hide the proposal, change nothing. */
    dismissSuggestion() {
      if (state.reverse.status === "ready") patch({ reverse: { status: "idle" } });
    },

    /** The owner restored the customer's previous text ("Undo"): the suggestion may be applied again. */
    revertApplied() {
      if (state.reverse.status === "ready" && state.reverse.applied) {
        patch({ reverse: { status: "ready", suggestion: state.reverse.suggestion, applied: false } });
      }
    },

    /**
     * The customer explicitly chose "Use this as my address". Returns the text
     * the owner should write into the street-address field, once per suggestion.
     */
    applySuggestion(): string | undefined {
      if (state.reverse.status !== "ready" || state.reverse.applied) return undefined;
      const { suggestion } = state.reverse;
      patch({ reverse: { status: "ready", suggestion, applied: true } });
      return suggestion.streetLine;
    },
  };
}

export type PickerSession = ReturnType<typeof createPickerSession>;
