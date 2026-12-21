"use client";

import { useCallback, useState } from "react";

import { useT } from "@/components/shared/locale-provider";
import { useVisiblePolling } from "@/components/support/use-visible-polling";
import { formatNumber } from "@/lib/format";
import { formatCount } from "@/lib/i18n";
import { SUPPORT_BADGE_POLL_INTERVAL_MS } from "@/lib/support/model";

/**
 * Admin nav badge: how many conversations have customer messages no administrator has opened yet. One capped count per minute,
 * only while the tab is visible; a 401/403 stops the polling (the session ended or the role was removed).
 */
export default function SupportNavBadge() {
  const { locale } = useT();
  const [count, setCount] = useState(0);

  const refresh = useCallback(async () => {
    const response = await fetch("/api/support/admin/conversations", { cache: "no-store" });
    if (response.status === 401 || response.status === 403) return false;
    if (!response.ok) return true;
    const data = (await response.json()) as { unreadConversations?: number };
    setCount(typeof data.unreadConversations === "number" ? data.unreadConversations : 0);
    return true;
  }, []);

  useVisiblePolling(refresh, SUPPORT_BADGE_POLL_INTERVAL_MS, { immediate: true });

  if (count === 0) return null;

  return (
    <span
      aria-label={formatCount(locale, "unreadSupport", count)}
      className="ms-auto flex size-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold leading-none text-destructive-foreground"
    >
      {count > 9 ? `${formatNumber(locale, 9)}+` : formatNumber(locale, count)}
    </span>
  );
}
