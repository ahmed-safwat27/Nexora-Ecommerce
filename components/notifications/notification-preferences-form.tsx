"use client";

import { useActionState } from "react";

import { Button } from "@/components/ui/button";
import { useT } from "@/components/shared/locale-provider";
import { updateNotificationPreferencesAction, type NotificationPreferencesState } from "@/lib/actions/customer-notification.actions";

/** The single optional switch. Payment, refund and cancellation notices are essential and have no control here. */
export function NotificationPreferencesForm({ orderUpdates }: { orderUpdates: boolean }) {
  const { t } = useT();
  const [state, formAction, pending] = useActionState<NotificationPreferencesState, FormData>(updateNotificationPreferencesAction, { status: "idle", orderUpdates });
  const checked = state.orderUpdates ?? orderUpdates;

  return (
    <form action={formAction} className="rounded-xl border bg-card p-4">
      <h3 className="text-base font-semibold">{t.notifPrefsTitle}</h3>
      <div className="mt-3 flex items-start gap-3">
        <input
          id="orderUpdates"
          name="orderUpdates"
          type="checkbox"
          defaultChecked={checked}
          key={String(checked)}
          className="mt-1 size-4 accent-[var(--primary)]"
        />
        <label htmlFor="orderUpdates" className="text-sm">
          <span className="block font-medium">{t.notifPrefsOrderUpdates}</span>
          <span className="block text-muted-foreground">{t.notifPrefsOrderUpdatesHelp}</span>
        </label>
      </div>
      <p className="mt-3 text-xs text-muted-foreground">{t.notifPrefsEssential}</p>
      <div className="mt-4 flex items-center gap-3">
        <Button type="submit" size="sm" disabled={pending}>{t.notifPrefsSave}</Button>
        <p role="status" aria-live="polite" className="text-sm">
          {state.status === "saved" ? <span className="text-success-text">{t.notifPrefsSaved}</span> : null}
          {state.status === "error" ? <span className="text-destructive-text">{t.notifPrefsError}</span> : null}
          {state.status === "rate_limited" ? <span className="text-destructive-text">{t.notifRateLimited}</span> : null}
        </p>
      </div>
    </form>
  );
}
