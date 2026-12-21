"use client";

import Link from "next/link";
import { BellIcon, ShieldAlertIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { NotificationBody } from "@/components/notifications/notification-body";
import { useT } from "@/components/shared/locale-provider";
import { formatNumber } from "@/lib/format";
import { formatMessage } from "@/lib/i18n";
import { UNREAD_COUNT_CAP } from "@/lib/notifications";
import type { NotificationFeed } from "@/lib/hooks/use-notification-feed";

type Props = { feed: NotificationFeed };

/** "99+" once the (bounded) count reaches the cap, so a huge backlog can't break the badge layout. */
function badgeText(locale: Parameters<typeof formatNumber>[0], count: number) {
  return count >= UNREAD_COUNT_CAP ? `${formatNumber(locale, UNREAD_COUNT_CAP - 1)}+` : formatNumber(locale, count);
}

/**
 * Header bell for ONE audience (customer or administrator). Presentational: state, polling and actions live in
 * `useNotificationFeed`, called once by the header so both bell positions (desktop/mobile) share one poll loop. The two
 * audiences are visually and verbally distinct (bell vs shield-bell icon, different accessible names, separate "view all"
 * pages), because an administrator sees both bells.
 */
export default function NotificationBell({ feed }: Props) {
  const { t, locale } = useT();
  const isAdmin = feed.audience === "ADMIN";
  const Icon = isAdmin ? ShieldAlertIcon : BellIcon;
  const count = formatNumber(locale, Math.min(feed.unreadCount, UNREAD_COUNT_CAP));
  const label =
    feed.unreadCount > 0
      ? formatMessage(isAdmin ? t.notifAdminBellLabel : t.notifBellLabel, { count: feed.unreadCount >= UNREAD_COUNT_CAP ? `${formatNumber(locale, UNREAD_COUNT_CAP - 1)}+` : count })
      : isAdmin
        ? t.notifAdminCenterTitle
        : t.notifications;
  const viewAllHref = isAdmin ? "/admin/notifications" : "/account/notifications";

  return (
    <DropdownMenu onOpenChange={(open) => (open ? feed.loadFirstPage() : undefined)}>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon" className="relative" aria-label={label} />}>
        <Icon className="size-4" />
        {feed.unreadCount > 0 ? (
          <span
            aria-hidden="true"
            className="absolute -end-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-semibold leading-none text-destructive-foreground"
          >
            {badgeText(locale, feed.unreadCount)}
          </span>
        ) : null}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-96 max-w-[calc(100vw-2rem)]">
        <div className="flex items-center justify-between gap-2 px-1.5 py-1">
          <span className="text-sm font-medium">{isAdmin ? t.notifAdminCenterTitle : t.notifCenterTitle}</span>
          {feed.unreadCount > 0 ? (
            <button type="button" onClick={feed.markAllRead} className="text-xs font-medium text-primary-text hover:underline">
              {t.markAllRead}
            </button>
          ) : null}
        </div>
        <DropdownMenuSeparator />
        {feed.actionError ? (
          <p role="alert" className="px-1.5 py-2 text-xs text-destructive-text">
            {feed.actionError === "RATE_LIMITED" ? t.notifRateLimited : t.notifActionFailed}
          </p>
        ) : null}
        {feed.status === "loading" && feed.items.length === 0 ? (
          <p role="status" className="px-1.5 py-4 text-center text-sm text-muted-foreground">{t.notifLoading}</p>
        ) : feed.status === "error" ? (
          <div role="alert" className="flex flex-col items-center gap-2 px-1.5 py-4 text-center text-sm text-muted-foreground">
            <p>{t.notifLoadError}</p>
            <Button type="button" size="sm" variant="outline" onClick={feed.loadFirstPage}>{t.notifRetry}</Button>
          </div>
        ) : feed.items.length === 0 ? (
          <p className="px-1.5 py-4 text-center text-sm text-muted-foreground">{isAdmin ? t.notifEmptyAdmin : t.notifEmptyCustomer}</p>
        ) : (
          feed.items.map((notification) =>
            notification.href ? (
              <DropdownMenuItem
                key={notification.id}
                render={<Link href={notification.href} onClick={() => feed.markRead(notification.id)} />}
                className="items-start whitespace-normal"
              >
                <NotificationBody notification={notification} />
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem key={notification.id} onClick={() => feed.markRead(notification.id)} className="items-start whitespace-normal">
                <NotificationBody notification={notification} />
              </DropdownMenuItem>
            ),
          )
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem render={<Link href={viewAllHref} />} className="justify-center text-sm font-medium text-primary-text">
          {t.notifViewAll}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
