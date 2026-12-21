"use client";

import { InfoIcon, CircleCheckIcon, TriangleAlertIcon, OctagonAlertIcon } from "lucide-react";

import { useT } from "@/components/shared/locale-provider";
import { cn } from "@/lib/utils";
import { formatNotificationTime, type NotificationView } from "@/lib/notifications";

const SEVERITY = {
  info: { icon: InfoIcon, className: "text-primary-text", labelKey: "notifSeverityInfo" },
  success: { icon: CircleCheckIcon, className: "text-success-text", labelKey: "notifSeveritySuccess" },
  warning: { icon: TriangleAlertIcon, className: "text-warning-text", labelKey: "notifSeverityWarning" },
  critical: { icon: OctagonAlertIcon, className: "text-destructive-text", labelKey: "notifSeverityCritical" },
} as const;

/**
 * The visual content of one notification, shared by the dropdown and the full pages. The text arrives already rendered in
 * the request locale by the server (`NotificationView`), so nothing here builds a sentence. Meaning never relies on colour
 * alone: the icon is accompanied by screen-reader text for severity and unread state.
 */
export function NotificationBody({ notification }: { notification: NotificationView }) {
  const { t, locale } = useT();
  const severity = SEVERITY[notification.severity];
  const Icon = severity.icon;
  return (
    <span className="flex min-w-0 flex-1 items-start gap-2.5">
      <Icon aria-hidden="true" className={cn("mt-0.5 size-4 shrink-0", severity.className)} />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-center gap-2">
          {!notification.isRead ? <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-primary" /> : null}
          <span className={cn("min-w-0 break-words text-sm", notification.isRead ? "font-normal" : "font-semibold")}>
            <span className="sr-only">
              {!notification.isRead ? `${t.notifUnreadItem}. ` : ""}
              {`${t[severity.labelKey]}. `}
            </span>
            {notification.title}
          </span>
        </span>
        <span className="break-words text-xs text-muted-foreground">{notification.message}</span>
        <time dateTime={notification.createdAt} className="text-xs text-muted-foreground">
          {formatNotificationTime(notification.createdAt, undefined, locale)}
        </time>
      </span>
    </span>
  );
}
