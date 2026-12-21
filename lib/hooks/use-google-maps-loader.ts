"use client";

import { useCallback, useEffect, useState } from "react";

import { GOOGLE_MAPS_API_KEY } from "@/lib/constants";
import {
  createGoogleMapsLoader,
  GoogleMapsLoadError,
  type GoogleMapsFailureReason,
  type MapsDocument,
  type MapsWindow,
} from "@/lib/maps/google-maps-loader";

export type GoogleMapsLoaderStatus = "idle" | "loading" | "ready" | "error";

export type GoogleMapsLoaderState = {
  status: GoogleMapsLoaderStatus;
  /** Set when `status` is `"error"`. */
  reason?: GoogleMapsFailureReason;
  /** Re-attempts loading after a retryable failure. */
  retry: () => void;
};

// One loader per page. Browser globals are only read lazily inside `load()`,
// which only runs from an effect, so importing this module during SSR is safe.
const sharedLoader = createGoogleMapsLoader({
  getApiKey: () => GOOGLE_MAPS_API_KEY,
  getWindow: () => (typeof window === "undefined" ? undefined : (window as unknown as MapsWindow)),
  getDocument: () => (typeof document === "undefined" ? undefined : (document as unknown as MapsDocument)),
});

type InternalState = { status: GoogleMapsLoaderStatus; reason?: GoogleMapsFailureReason };

/**
 * Lazily loads the Google Maps JS SDK only while `enabled` is true (i.e. while
 * the "refine location on map" sheet is open), so a customer who never opens
 * the map never pays for the script.
 *
 * Never throws. A missing key, a network failure, a timeout, a Google
 * authentication failure or an init error all resolve to `status: "error"`
 * with a `reason`, so the caller can show a localized message and keep the
 * manual address form usable — Google Maps must never be able to block
 * checkout. `"ready"` is reported only after the required libraries are
 * actually imported (see `lib/maps/google-maps-loader.ts`).
 */
export function useGoogleMapsLoader(enabled: boolean, language?: string): GoogleMapsLoaderState {
  const [state, setState] = useState<InternalState>({ status: "idle" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled) return;

    // Prevents any state update (and therefore any map initialization that
    // depends on it) after the component has unmounted or the sheet closed.
    let cancelled = false;

    const unsubscribe = sharedLoader.onAuthFailure(() => {
      if (!cancelled) setState({ status: "error", reason: "auth-failure" });
    });

    // Every `setState` happens inside a promise callback, never as a direct
    // synchronous statement in the effect body.
    Promise.resolve()
      .then(() => {
        if (cancelled) return undefined;
        setState((current) => (current.status === "ready" ? current : { status: "loading" }));
        return sharedLoader.load({ language });
      })
      .then(() => {
        if (cancelled) return;
        setState((current) => (current.status === "error" && current.reason === "auth-failure" ? current : { status: "ready" }));
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setState({ status: "error", reason: error instanceof GoogleMapsLoadError ? error.reason : "init-failure" });
      });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [enabled, language, attempt]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  return { status: enabled ? state.status : "idle", reason: state.reason, retry };
}
