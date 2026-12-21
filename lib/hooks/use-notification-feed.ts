"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { markNotificationReadAction, markAllNotificationsReadAction } from "@/lib/actions/notification.actions";
import { markAllCustomerNotificationsReadAction, markCustomerNotificationReadAction } from "@/lib/actions/customer-notification.actions";
import { NOTIFICATION_POLL_INTERVAL_MS, NOTIFICATION_RECENT_LIMIT, type NotificationView } from "@/lib/notifications";
import type { NotificationActionResult } from "@/lib/notifications/action-core";

/** Fired after a mark-read so other mounted feeds (header badge vs. full page) refresh their unread count. */
const CHANGED_EVENT = "nexora:notifications-changed";

export type FeedAudience = "CUSTOMER" | "ADMIN";
export type FeedStatus = "idle" | "loading" | "ready" | "error";
export type FeedActionError = "RATE_LIMITED" | "FAILED" | null;

type ListResponse = { items: NotificationView[]; nextCursor: string | null; unreadCount: number };

const ENDPOINTS = {
  CUSTOMER: { list: "/api/notifications", count: "/api/notifications/unread-count" },
  ADMIN: { list: "/api/admin/notifications", count: "/api/admin/notifications/unread-count" },
} as const;

const isAbort = (error: unknown) => error instanceof DOMException && error.name === "AbortError";

/**
 * Client state for one audience's notification inbox.
 *
 * - The badge polls only the cheap unread-count endpoint, every 60s, and only while the tab is visible (plus once when the
 *   tab becomes visible again). It never fetches the list.
 * - The list is fetched on demand (`loadFirstPage`, when the dropdown or page opens) and extended with the opaque cursor.
 * - Every request carries an AbortController; a response that is no longer the latest request is dropped, so a slow poll
 *   can't overwrite newer state.
 * - Mark-read updates the UI optimistically, then reconciles with the unread count the server returns; on failure it
 *   restores the previous state and surfaces `actionError`.
 *
 * The hook is called once by the header `Menu` (which renders the bell in a desktop and a mobile position) so the two
 * positions share one poll loop.
 */
export function useNotificationFeed(audience: FeedAudience, enabled: boolean, pageSize: number = NOTIFICATION_RECENT_LIMIT) {
  const endpoints = ENDPOINTS[audience];
  const [items, setItems] = useState<NotificationView[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);
  const [status, setStatus] = useState<FeedStatus>("idle");
  const [loadingMore, setLoadingMore] = useState(false);
  const [actionError, setActionError] = useState<FeedActionError>(null);

  const listAbort = useRef<AbortController | null>(null);
  const countAbort = useRef<AbortController | null>(null);
  const itemsRef = useRef<NotificationView[]>([]);
  const unreadCountRef = useRef(0);
  useEffect(() => {
    itemsRef.current = items;
    unreadCountRef.current = unreadCount;
  }, [items, unreadCount]);

  const refreshCount = useCallback(() => {
    countAbort.current?.abort();
    const controller = new AbortController();
    countAbort.current = controller;
    fetch(endpoints.count, { signal: controller.signal, cache: "no-store" })
      .then((response) => (response.ok ? (response.json() as Promise<{ unreadCount: number }>) : null))
      .then((data) => {
        if (data && countAbort.current === controller && Number.isInteger(data.unreadCount)) setUnreadCount(data.unreadCount);
      })
      .catch(() => {
        // A missed poll (network blip, aborted by a newer poll) only means a slightly stale badge until the next tick.
      });
  }, [endpoints.count]);

  const loadFirstPage = useCallback(() => {
    listAbort.current?.abort();
    const controller = new AbortController();
    listAbort.current = controller;
    setStatus("loading");
    setLoadingMore(false);
    fetch(`${endpoints.list}?limit=${pageSize}`, { signal: controller.signal, cache: "no-store" })
      .then((response) => (response.ok ? (response.json() as Promise<ListResponse>) : Promise.reject(new Error("LIST_FAILED"))))
      .then((data) => {
        if (listAbort.current !== controller) return;
        setItems(data.items);
        setNextCursor(data.nextCursor);
        setUnreadCount(data.unreadCount);
        setStatus("ready");
      })
      .catch((error: unknown) => {
        if (isAbort(error) || listAbort.current !== controller) return;
        setStatus("error");
      });
  }, [endpoints.list, pageSize]);

  const loadMore = useCallback(() => {
    if (!nextCursor) return;
    listAbort.current?.abort();
    const controller = new AbortController();
    listAbort.current = controller;
    setLoadingMore(true);
    fetch(`${endpoints.list}?limit=${pageSize}&cursor=${encodeURIComponent(nextCursor)}`, { signal: controller.signal, cache: "no-store" })
      .then((response) => (response.ok ? (response.json() as Promise<ListResponse>) : Promise.reject(new Error("LIST_FAILED"))))
      .then((data) => {
        if (listAbort.current !== controller) return;
        setItems((previous) => {
          const known = new Set(previous.map((item) => item.id));
          return [...previous, ...data.items.filter((item) => !known.has(item.id))];
        });
        setNextCursor(data.nextCursor);
        setUnreadCount(data.unreadCount);
        setLoadingMore(false);
      })
      .catch((error: unknown) => {
        if (isAbort(error) || listAbort.current !== controller) return;
        setLoadingMore(false);
        setActionError("FAILED");
      });
  }, [endpoints.list, nextCursor, pageSize]);

  // Badge polling: only while enabled and the tab is visible.
  useEffect(() => {
    if (!enabled) return;
    let interval: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (interval !== null) return;
      refreshCount();
      interval = setInterval(refreshCount, NOTIFICATION_POLL_INTERVAL_MS);
    };
    const stop = () => {
      if (interval !== null) clearInterval(interval);
      interval = null;
    };
    const onVisibility = () => (document.visibilityState === "visible" ? start() : stop());
    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener(CHANGED_EVENT, refreshCount);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener(CHANGED_EVENT, refreshCount);
      stop();
      countAbort.current?.abort();
      listAbort.current?.abort();
    };
  }, [enabled, refreshCount]);

  const applyResult = useCallback((result: NotificationActionResult, rollback: () => void) => {
    if (result.ok) {
      setUnreadCount(result.unreadCount);
      setActionError(null);
      window.dispatchEvent(new Event(CHANGED_EVENT));
      return;
    }
    rollback();
    setActionError(result.error === "RATE_LIMITED" ? "RATE_LIMITED" : "FAILED");
  }, []);

  const markRead = useCallback(
    (id: string) => {
      const target = itemsRef.current.find((item) => item.id === id);
      if (!target || target.isRead) return;
      setItems((previous) => previous.map((item) => (item.id === id ? { ...item, isRead: true } : item)));
      setUnreadCount((previous) => Math.max(0, previous - 1));
      const formData = new FormData();
      formData.set("id", id);
      const action = audience === "ADMIN" ? markNotificationReadAction : markCustomerNotificationReadAction;
      const rollback = () => {
        setItems((previous) => previous.map((item) => (item.id === id ? { ...item, isRead: false } : item)));
        setUnreadCount((previous) => previous + 1);
      };
      action(formData).then((result) => applyResult(result, rollback), () => {
        rollback();
        setActionError("FAILED");
      });
    },
    [audience, applyResult],
  );

  const markAllRead = useCallback(() => {
    const snapshot = itemsRef.current;
    setItems((previous) => previous.map((item) => ({ ...item, isRead: true })));
    const previousCount = unreadCountRef.current;
    setUnreadCount(0);
    const action = audience === "ADMIN" ? markAllNotificationsReadAction : markAllCustomerNotificationsReadAction;
    const rollback = () => {
      setItems(snapshot);
      setUnreadCount(previousCount);
    };
    action().then((result) => applyResult(result, rollback), () => {
      rollback();
      setActionError("FAILED");
    });
  }, [audience, applyResult]);

  const dismissError = useCallback(() => setActionError(null), []);

  return { audience, items, nextCursor, unreadCount, status, loadingMore, actionError, loadFirstPage, loadMore, markRead, markAllRead, refreshCount, dismissError };
}

export type NotificationFeed = ReturnType<typeof useNotificationFeed>;
