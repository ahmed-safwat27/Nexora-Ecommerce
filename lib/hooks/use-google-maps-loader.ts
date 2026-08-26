"use client";

import { useEffect, useState } from "react";
import { GOOGLE_MAPS_API_KEY } from "@/lib/constants";

export type GoogleMapsLoaderStatus = "idle" | "loading" | "ready" | "error";

let scriptLoadPromise: Promise<void> | null = null;

function loadGoogleMapsScript(): Promise<void> {
  if (window.google?.maps) return Promise.resolve();
  if (scriptLoadPromise) return scriptLoadPromise;

  scriptLoadPromise = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(GOOGLE_MAPS_API_KEY)}&loading=async`;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Google Maps script failed to load."));
    document.head.appendChild(script);
  });

  // Let a failed load be retried the next time the map dialog opens instead
  // of permanently poisoning the module-level cache.
  scriptLoadPromise.catch(() => { scriptLoadPromise = null; });

  return scriptLoadPromise;
}

/**
 * Lazily loads the Google Maps JS SDK only while `enabled` is true (i.e.
 * while the "refine location on map" sheet is open), so a customer who
 * never opens the map never pays for the script.
 *
 * Never throws. A missing API key, a network failure, or an init error all
 * resolve to `"error"` so the caller can fall back to manual address entry
 * — Google Maps must never be able to block checkout.
 */
export function useGoogleMapsLoader(enabled: boolean): GoogleMapsLoaderStatus {
  const [status, setStatus] = useState<GoogleMapsLoaderStatus>("idle");

  useEffect(() => {
    if (!enabled) return;

    let cancelled = false;

    // Every `setStatus` call below happens inside a promise callback (never
    // as a direct synchronous statement in the effect body), including the
    // "missing key" and "already loaded" cases — deferring them keeps this
    // effect purely about synchronizing with the external Maps script.
    Promise.resolve()
      .then(() => {
        if (cancelled) return;
        if (!GOOGLE_MAPS_API_KEY) throw new Error("Google Maps API key is not configured.");
        if (window.google?.maps) return;
        setStatus("loading");
        return loadGoogleMapsScript();
      })
      .then(() => { if (!cancelled) setStatus("ready"); })
      .catch(() => { if (!cancelled) setStatus("error"); });

    return () => { cancelled = true; };
  }, [enabled]);

  return status;
}
