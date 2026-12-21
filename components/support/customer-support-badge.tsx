"use client";

import { useCallback, useState } from "react";

import { useT } from "@/components/shared/locale-provider";
import { useVisiblePolling } from "@/components/support/use-visible-polling";
import { formatNumber } from "@/lib/format";
import { formatCount } from "@/lib/i18n";
import { SUPPORT_BADGE_POLL_INTERVAL_MS } from "@/lib/support/model";

/** Account nav badge: conversations with a support reply the customer has not opened yet (capped count, once a minute, visible tab only). */
export default function CustomerSupportBadge() {
  const { locale } = useT();
  const [count, setCount] = useState(0);

  const refresh = useCallback(async () => {
    const response = await fetch("/api/support/conversation", { cache: "no-store" });
    if (response.status === 401) return false;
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
