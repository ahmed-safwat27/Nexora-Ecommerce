"use client";

import { startTransition, useActionState, useId, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/components/shared/locale-provider";
import {
  closeReconciliationCaseAction, linkReconciliationCaseAction, openRefundOperationAction, recordRefundAction, startCaseReviewAction,
  type ReconciliationActionState,
} from "@/lib/actions/reconciliation.actions";

const initial: ReconciliationActionState = {};

/**
 * React 19 clears an uncontrolled form after its action finishes, even when the action failed. For a financial form that would
 * throw away the amount, the explanation and the confirmation the administrator just typed. Submitting through a transition keeps
 * the values on screen (errors are shown next to them); a successful submit remounts the form through its `key` instead.
 */
function submitWith(action: (payload: FormData) => void) {
  return (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget, (event.nativeEvent as SubmitEvent).submitter);
    startTransition(() => action(data));
  };
}

function Feedback({ state, id }: { state: ReconciliationActionState; id: string }) {
  const { lm } = useT();
  if (!state.message) return null;
  // role=status announces success politely; role=alert interrupts for errors. Messages are curated server strings, localized here.
  return <p id={id} role={state.success ? "status" : "alert"} className={state.success ? "text-sm text-emerald-700 dark:text-emerald-400" : "text-sm text-destructive"}>{lm(state.message)}</p>;
}

function FieldError({ state, name, id }: { state: ReconciliationActionState; name: string; id: string }) {
  const { lm } = useT();
  const message = state.fieldErrors?.[name]?.[0];
  return message ? <p id={id} className="text-xs text-destructive">{lm(message)}</p> : null;
}

function Field({ label, name, state, children }: { label: string; name: string; state: ReconciliationActionState; children: (props: { id: string; "aria-describedby"?: string; "aria-invalid"?: boolean }) => React.ReactNode }) {
  const base = useId();
  const errorId = `${base}-error`;
  const invalid = Boolean(state.fieldErrors?.[name]?.length);
  return (
    <div className="grid gap-1">
      <label htmlFor={base} className="text-sm font-medium">{label}</label>
      {children({ id: base, "aria-describedby": invalid ? errorId : undefined, "aria-invalid": invalid || undefined })}
      <FieldError state={state} name={name} id={errorId} />
    </div>
  );
}

function Confirm({ name, label, state, required = true }: { name: string; label: string; state: ReconciliationActionState; required?: boolean }) {
  const id = useId();
  const { lm } = useT();
  const message = state.fieldErrors?.[name]?.[0];
  return (
    <div className="grid gap-1">
      <label htmlFor={id} className="flex items-start gap-2 text-sm"><input id={id} type="checkbox" name={name} required={required} aria-invalid={message ? true : undefined} className="mt-1 size-4" /> <span>{label}</span></label>
      {message ? <p className="text-xs text-destructive">{lm(message)}</p> : null}
    </div>
  );
}

/**
 * The refund panel of a payment (Phase 6.1). It stays mounted for the whole life of the page so the confirmation of a saved
 * refund is not lost when the payment's state changes under it.
 *
 * The idempotency identity is NOT made here and NOT made by the page render: `operationId` is the id of the refund operation
 * the server has open for this payment (null when none). Reloading therefore shows the same id until the refund is saved,
 * and once it is saved the form is gone: another refund needs an explicit "Start recording a refund", which asks the server
 * for a new operation. A stale form that is submitted twice carries a consumed id and is answered "already recorded".
 */
export function RefundRecordingPanel({ paymentId, caseId, currency, remainingMoney, operationId, refundable, unavailableText }: { paymentId: string; caseId?: string; currency: string; remainingMoney: string; operationId: string | null; refundable: boolean; unavailableText: string }) {
  const [state, action, pending] = useActionState(recordRefundAction, initial);
  const [openState, openAction, opening] = useActionState(openRefundOperationAction, initial);
  const { t } = useT();
  const feedbackId = useId();
  const openFeedbackId = useId();
  const showForm = refundable && operationId !== null;
  return (
    <div className="grid gap-3">
      <h3 className="text-lg font-semibold">{t.refundFormTitle}</h3>
      <p className="text-sm text-muted-foreground">{t.refundFormIntro}</p>
      {!refundable ? <p className="text-sm text-muted-foreground">{unavailableText}</p> : null}
      {refundable && operationId === null ? (
        <form onSubmit={submitWith(openAction)} className="grid gap-3" aria-describedby={openState.message ? openFeedbackId : undefined}>
          <p className="text-sm text-muted-foreground">{t.refundOperationIntro}</p>
          <input type="hidden" name="paymentId" value={paymentId} />
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="outline" disabled={opening}>{t.refundStart}</Button>
            <Feedback state={openState} id={openFeedbackId} />
          </div>
        </form>
      ) : null}
      {showForm ? (
        <form key={operationId} onSubmit={submitWith(action)} className="grid gap-3" aria-describedby={state.message ? feedbackId : undefined}>
          <input type="hidden" name="paymentId" value={paymentId} />
          {caseId ? <input type="hidden" name="caseId" value={caseId} /> : null}
          <input type="hidden" name="operationId" value={operationId} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label={`${t.refundAmount} (≤ ${remainingMoney})`} name="amount" state={state}>{(p) => <Input {...p} name="amount" inputMode="decimal" dir="ltr" autoComplete="off" placeholder="0.00" required />}</Field>
            <Field label={t.refundCurrency} name="currency" state={state}>{(p) => <Input {...p} name="currency" dir="ltr" defaultValue={currency} maxLength={3} required />}</Field>
            <Field label={t.refundReference} name="providerRefundReference" state={state}>{(p) => <Input {...p} name="providerRefundReference" dir="ltr" autoComplete="off" maxLength={100} />}</Field>
            <Field label={t.refundDate} name="externalRefundedAt" state={state}>{(p) => <Input {...p} name="externalRefundedAt" type="datetime-local" dir="ltr" />}</Field>
          </div>
          <Field label={t.refundHow} name="reason" state={state}>{(p) => <Textarea {...p} name="reason" rows={3} maxLength={500} required />}</Field>
          <Confirm name="confirmVerified" label={t.refundConfirm} state={state} />
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={pending}>{t.refundSubmit}</Button>
          </div>
        </form>
      ) : null}
      {/* Outside the form so a saved refund's confirmation survives the form being replaced by the "start" button. */}
      <Feedback state={state} id={feedbackId} />
    </div>
  );
}

export function StartReviewForm({ caseId, status }: { caseId: string; status: string }) {
  const [state, action, pending] = useActionState(startCaseReviewAction, initial);
  const { t } = useT();
  const feedbackId = useId();
  // Stays mounted after the status changes so its confirmation message is not lost; renders nothing when there is nothing to do or say.
  if (status !== "OPEN" && !state.message) return null;
  return (
    <div className="rounded-xl border p-5 lg:col-span-2">
      <form onSubmit={submitWith(action)} className="flex flex-wrap items-center gap-3" aria-describedby={state.message ? feedbackId : undefined}>
        <input type="hidden" name="caseId" value={caseId} />
        {status === "OPEN" ? <Button type="submit" variant="outline" disabled={pending}>{t.rcStartReview}</Button> : null}
        <Feedback state={state} id={feedbackId} />
      </form>
    </div>
  );
}

export function CloseCaseForm({ caseId, closed }: { caseId: string; closed: boolean }) {
  const [state, action, pending] = useActionState(closeReconciliationCaseAction, initial);
  const { t } = useT();
  const feedbackId = useId();
  // Stays mounted when the case closes so the "Case resolved." / "Case dismissed." confirmation is not lost with the form.
  if (closed) return state.message ? <div className="rounded-xl border p-5 lg:col-span-2"><Feedback state={state} id={feedbackId} /></div> : null;
  return (
    <div className="rounded-xl border p-5">
      <form onSubmit={submitWith(action)} className="grid gap-3" aria-describedby={state.message ? feedbackId : undefined}>
        <input type="hidden" name="caseId" value={caseId} />
        <p className="text-sm text-muted-foreground">{t.rcCloseHelp}</p>
        <Field label={t.rcNoteLabel} name="note" state={state}>{(p) => <Textarea {...p} name="note" rows={3} maxLength={1000} required />}</Field>
        <Confirm name="confirmReviewed" label={t.rcConfirmReviewed} state={state} />
        <Confirm name="confirmNoRefund" label={t.rcConfirmNoRefund} state={state} required={false} />
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" name="outcome" value="RESOLVED" disabled={pending}>{t.rcResolveCase}</Button>
          <Button type="submit" name="outcome" value="DISMISSED" variant="outline" disabled={pending}>{t.rcDismissCase}</Button>
          <Feedback state={state} id={feedbackId} />
        </div>
      </form>
    </div>
  );
}

export function LinkCaseForm({ caseId }: { caseId: string }) {
  const [state, action, pending] = useActionState(linkReconciliationCaseAction, initial);
  const { t } = useT();
  const feedbackId = useId();
  return (
    <form onSubmit={submitWith(action)} className="grid gap-3" aria-describedby={state.message ? feedbackId : undefined}>
      <h3 className="text-lg font-semibold">{t.rcLinkTitle}</h3>
      <input type="hidden" name="caseId" value={caseId} />
      <Field label={t.rcLinkPaymentId} name="paymentId" state={state}>{(p) => <Input {...p} name="paymentId" dir="ltr" autoComplete="off" required />}</Field>
      <Field label={t.rcLinkExplain} name="explanation" state={state}>{(p) => <Textarea {...p} name="explanation" rows={3} maxLength={1000} required />}</Field>
      <Confirm name="confirmVerified" label={t.rcLinkConfirm} state={state} />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="outline" disabled={pending}>{t.rcLinkSubmit}</Button>
        <Feedback state={state} id={feedbackId} />
      </div>
    </form>
  );
}
