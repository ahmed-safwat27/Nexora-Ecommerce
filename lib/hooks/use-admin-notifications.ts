"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import { markAllNotificationsReadAction, markNotificationReadAction } from "@/lib/actions/notification.actions";
import { NOTIFICATION_POLL_INTERVAL_MS } from "@/lib/notifications";

export type NotificationItem = {
  id: string;
  title: string;
  message: string;
  orderId: string;
  isRead: boolean;
  createdAt: string;
};

/**
 * Admin-only notification state + poll loop. The header renders the bell
 * icon twice (a desktop position and a mobile position, toggled with CSS
 * so only one is visible at a time) — this hook is called once by the
 * shared `Menu` component so both bell instances read the same state
 * instead of each mounting its own fetch/poll loop and doubling the
 * request rate.
 */
export function useAdminNotifications() {
  const { data: session } = useSession();
  const isAdmin = session?.user?.role === "ADMIN";

  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const abortRef = useRef<AbortController | null>(null);

  const refresh = useCallback(() => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    fetch("/api/admin/notifications", { signal: controller.signal })
      .then((response) => (response.ok ? (response.json() as Promise<{ notifications: NotificationItem[]; unreadCount: number }>) : null))
      .then((data) => {
        if (!data || abortRef.current !== controller) return;
        setNotifications(data.notifications);
        setUnreadCount(data.unreadCount);
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
        // Silent: a missed poll just means slightly stale badge/list until
        // the next 30s tick or the next popover open.
      });
  }, []);

  useEffect(() => {
    if (!isAdmin) return;
    refresh();
    const interval = setInterval(refresh, NOTIFICATION_POLL_INTERVAL_MS);
    return () => {
      clearInterval(interval);
      abortRef.current?.abort();
    };
  }, [isAdmin, refresh]);

  const markRead = useCallback((id: string) => {
    setNotifications((prev) => prev.map((notification) => (notification.id === id ? { ...notification, isRead: true } : notification)));
    setUnreadCount((prev) => {
      const wasUnread = notifications.find((notification) => notification.id === id)?.isRead === false;
      return wasUnread ? Math.max(0, prev - 1) : prev;
    });
    const formData = new FormData();
    formData.set("id", id);
    void markNotificationReadAction(formData);
  }, [notifications]);

  const markAllRead = useCallback(() => {
    setNotifications((prev) => prev.map((notification) => ({ ...notification, isRead: true })));
    setUnreadCount(0);
    void markAllNotificationsReadAction();
  }, []);

  return { isAdmin, notifications, unreadCount, markRead, markAllRead };
}
