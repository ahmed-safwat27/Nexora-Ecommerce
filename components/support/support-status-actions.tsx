"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { useT } from "@/components/shared/locale-provider";
import { Button } from "@/components/ui/button";
import { changeSupportStatusAction } from "@/lib/actions/support.actions";
import { supportErrorText } from "@/lib/support/client";
import type { SupportStatus } from "@/lib/support/model";
import { ADMIN_STATUS_TRANSITIONS } from "@/lib/support/state-machine";

/**
 * Administrator status buttons. Only transitions the state machine allows from the CURRENT status are offered, but the server
 * decides: it re-checks the role, re-reads the status under a row lock, audits the change and notifies the customer.
 */
export function SupportStatusActions({ conversationId, status }: { conversationId: string; status: SupportStatus }) {
  const { t } = useT();
  const dict = t as unknown as Record<string, string>;
  const router = useRouter();
  const [pending, setPending] = useState<SupportStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const label: Record<SupportStatus, string | null> = {
    OPEN: t.supportActionReopen, WAITING_FOR_CUSTOMER: null, RESOLVED: t.supportActionResolve, CLOSED: t.supportActionClose,
  };

  async function change(to: SupportStatus) {
    if (pending) return;
    setPending(to);
    setError(null);
    setNotice(null);
    try {
      const result = await changeSupportStatusAction({ conversationId, status: to });
      if (result.ok) {
        setNotice(result.data.changed ? t.supportStatusUpdated : t.supportStatusUnchanged);
        router.refresh();
      } else {
        setError(supportErrorText(dict, result.code));
      }
    } catch {
      setError(dict.supportErrUnavailable);
    } finally {
      setPending(null);
    }
  }

  return (
    <section aria-labelledby="support-actions-heading" className="rounded-xl border bg-card p-4">
      <h2 id="support-actions-heading" className="mb-3 font-semibold">{t.supportActionsHeading}</h2>
      <div className="flex flex-wrap gap-2">
        {ADMIN_STATUS_TRANSITIONS[status].map((to) => label[to] ? (
          <Button key={to} type="button" variant={to === "CLOSED" ? "outline" : "default"} disabled={pending !== null} onClick={() => change(to)}>
            {label[to]}
          </Button>
        ) : null)}
      </div>
      {error ? <p role="alert" className="mt-3 text-sm text-destructive-text">{error}</p> : null}
      {notice ? <p role="status" className="mt-3 text-sm text-success-text">{notice}</p> : null}
    </section>
  );
}
