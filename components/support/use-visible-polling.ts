"use client";

import { useEffect, useRef } from "react";

/**
 * Calls `tick` every `intervalMs` while the tab is visible, once right away when the tab becomes visible again, and never while it is
 * hidden. Overlapping calls are skipped (a slow response never stacks requests). `tick` returns false to stop polling for good
 * (for example after a 401 or 404), so a dead session or a deleted conversation does not keep hitting the server.
 */
export function useVisiblePolling(tick: () => Promise<boolean | void>, intervalMs: number, options: { immediate?: boolean } = {}): void {
  const tickRef = useRef(tick);
  useEffect(() => { tickRef.current = tick; }, [tick]);
  const immediate = options.immediate ?? false;

  useEffect(() => {
    let stopped = false;
    let inFlight = false;
    const run = async () => {
      if (stopped || inFlight || document.visibilityState !== "visible") return;
      inFlight = true;
      try {
        if ((await tickRef.current()) === false) stopped = true;
      } catch {
        // A missed poll only means slightly stale content until the next tick.
      } finally {
        inFlight = false;
      }
    };
    if (immediate) void run();
    const interval = setInterval(() => void run(), intervalMs);
    const onVisible = () => { if (document.visibilityState === "visible") void run(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [intervalMs, immediate]);
}
