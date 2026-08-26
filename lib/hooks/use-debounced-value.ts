"use client";

import { useEffect, useState } from "react";

/**
 * Returns `value`, but only updates after it has stopped changing for
 * `delayMs`. Used to turn "search as you type" into a debounced request
 * instead of firing one request per keystroke.
 */
export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}
