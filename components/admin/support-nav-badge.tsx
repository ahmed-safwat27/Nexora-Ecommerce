"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { SUPPORT_POLL_INTERVAL_MS } from "@/lib/support";

/** Total unread-by-admin count across all support conversations, polled for the Admin nav link. */
export default function SupportNavBadge() {
  const [count, setCount] = useState(0);
  const abortRef = useRef<AbortController | null>(null);

  const refresh = useCallback(() => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    fetch("/api/support/admin/conversations", { signal: controller.signal })
      .then((response) => (response.ok ? (response.json() as Promise<{ totalUnread: number }>) : null))
      .then((data) => {
        if (!data || abortRef.current !== controller) return;
        setCount(data.totalUnread);
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
      });
  }, []);

  useEffect(() => {
    refresh();
    const interval = setInterval(refresh, SUPPORT_POLL_INTERVAL_MS);
    return () => {
      clearInterval(interval);
      abortRef.current?.abort();
    };
  }, [refresh]);

  if (count === 0) return null;

  return (
    <span
      aria-label={`${count} unread support ${count === 1 ? "message" : "messages"}`}
      className="ml-auto flex size-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold leading-none text-destructive-foreground"
    >
      {count > 9 ? "9+" : count}
    </span>
  );
}
