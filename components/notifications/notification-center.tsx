"use client";

import Link from "next/link";
import { useEffect } from "react";
import { CheckCheckIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { NotificationBody } from "@/components/notifications/notification-body";
import { useT } from "@/components/shared/locale-provider";
import { cn } from "@/lib/utils";
import { NOTIFICATION_PAGE_SIZE } from "@/lib/notifications";
import { useNotificationFeed, type FeedAudience } from "@/lib/hooks/use-notification-feed";

/**
 * Full-page inbox for one audience. The page that renders it has already authenticated (and, for the admin page, verified
 * the database role); the list itself still comes from the audience-scoped API, which re-checks on every request.
 */
export function NotificationCenter({ audience }: { audience: FeedAudience }) {
  const { t } = useT();
  const feed = useNotificationFeed(audience, false, NOTIFICATION_PAGE_SIZE);
  const { loadFirstPage } = feed;
  const isAdmin = audience === "ADMIN";

  useEffect(() => {
    loadFirstPage();
  }, [loadFirstPage]);

  return (
    <div>
      <div className="mb-3 flex min-h-9 items-center justify-end">
        {feed.unreadCount > 0 ? (
          <Button type="button" variant="outline" size="sm" onClick={feed.markAllRead}>
            <CheckCheckIcon aria-hidden="true" />
            {t.markAllRead}
          </Button>
        ) : null}
      </div>

      {feed.actionError ? (
        <p role="alert" className="mb-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive-text">
          {feed.actionError === "RATE_LIMITED" ? t.notifRateLimited : t.notifActionFailed}
        </p>
      ) : null}

      {feed.status === "loading" && feed.items.length === 0 ? (
        <p role="status" className="rounded-xl border bg-card p-8 text-center text-sm text-muted-foreground">{t.notifLoading}</p>
      ) : feed.status === "error" ? (
        <div role="alert" className="flex flex-col items-center gap-3 rounded-xl border bg-card p-8 text-center text-sm text-muted-foreground">
          <p>{t.notifLoadError}</p>
          <Button type="button" size="sm" variant="outline" onClick={loadFirstPage}>{t.notifRetry}</Button>
        </div>
      ) : feed.items.length === 0 ? (
        <p className="rounded-xl border bg-card p-8 text-center text-sm text-muted-foreground">{isAdmin ? t.notifEmptyAdmin : t.notifEmptyCustomer}</p>
      ) : (
        <>
          <ul className="divide-y overflow-hidden rounded-xl border bg-card">
            {feed.items.map((notification) => (
              <li key={notification.id} className={cn("flex flex-wrap items-start gap-3 p-4", !notification.isRead && "bg-primary/5")}>
                {notification.href ? (
                  <Link
                    href={notification.href}
                    onClick={() => feed.markRead(notification.id)}
                    className="flex min-w-0 flex-1 rounded-md outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
                  >
                    <NotificationBody notification={notification} />
                  </Link>
                ) : (
                  <div className="flex min-w-0 flex-1">
                    <NotificationBody notification={notification} />
                  </div>
                )}
                {!notification.isRead ? (
                  <Button type="button" variant="ghost" size="sm" onClick={() => feed.markRead(notification.id)}>
                    {t.notifMarkRead}
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
          {feed.nextCursor ? (
            <div className="mt-4 flex justify-center">
              <Button type="button" variant="outline" onClick={feed.loadMore} disabled={feed.loadingMore}>
                {feed.loadingMore ? t.notifLoading : t.notifLoadMore}
              </Button>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
