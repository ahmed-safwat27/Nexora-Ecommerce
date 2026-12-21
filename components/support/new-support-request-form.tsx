"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { useT } from "@/components/shared/locale-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { createSupportConversationAction } from "@/lib/actions/support.actions";
import { enumLabel } from "@/lib/enum-labels";
import { formatDate, formatNumber } from "@/lib/format";
import { formatMessage } from "@/lib/i18n";
import { clearDraft, newIdempotencyKey, readDraft, supportErrorText, supportFieldText, writeDraft } from "@/lib/support/client";
import { SUPPORT_CATEGORIES, SUPPORT_MESSAGE_MAX_LENGTH, SUPPORT_SUBJECT_MAX_LENGTH, type SupportFieldError } from "@/lib/support/model";
import type { OrderOption } from "@/lib/support/queries";

const SCOPE = "new";

/**
 * "New support request". The form generates the idempotency key of the attempt and keeps it with the draft, so a double click, a lost
 * response or a retry after an error can never create two conversations; editing after a failure starts a new attempt (new key).
 * The related order is only an id chosen from the customer's OWN orders (the server re-checks ownership; the client is never trusted).
 */
export function NewSupportRequestForm({ orders }: { orders: OrderOption[] }) {
  const { t, locale } = useT();
  const dict = t as unknown as Record<string, string>;
  const router = useRouter();

  const [subject, setSubject] = useState("");
  const [category, setCategory] = useState<string>("OTHER");
  const [orderId, setOrderId] = useState("");
  const [content, setContent] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<string, SupportFieldError>>>({});
  const keyRef = useRef("");
  const attemptedRef = useRef(false);
  const summaryRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const saved = readDraft(SCOPE);
    keyRef.current = saved?.key ?? newIdempotencyKey();
    if (!saved) return;
    /* eslint-disable react-hooks/set-state-in-effect -- one-time restore from sessionStorage after hydration */
    setContent(saved.text);
    if (saved.subject) setSubject(saved.subject);
    if (saved.category && (SUPPORT_CATEGORIES as readonly string[]).includes(saved.category)) setCategory(saved.category);
    if (saved.orderId && orders.some((order) => order.id === saved.orderId)) setOrderId(saved.orderId);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [orders]);

  function remember(next: { subject?: string; category?: string; orderId?: string; content?: string }) {
    if (attemptedRef.current) { keyRef.current = newIdempotencyKey(); attemptedRef.current = false; }
    writeDraft(SCOPE, { text: next.content ?? content, key: keyRef.current, subject: next.subject ?? subject, category: next.category ?? category, orderId: next.orderId ?? orderId });
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending) return;
    setSending(true);
    setError(null);
    setFieldErrors({});
    attemptedRef.current = true;
    writeDraft(SCOPE, { text: content, key: keyRef.current, subject, category, orderId });
    let result: Awaited<ReturnType<typeof createSupportConversationAction>> | null = null;
    try {
      result = await createSupportConversationAction({ subject, category, relatedOrderId: orderId, content, idempotencyKey: keyRef.current });
    } catch {
      result = null; // network failure: nothing is lost, the same key can be sent again
    }
    if (result?.ok) {
      clearDraft(SCOPE);
      router.push(`/account/support/${result.data.conversationId}`);
      return; // keep the button disabled while navigating
    }
    setError(result ? supportErrorText(dict, result.code) : dict.supportErrUnavailable);
    if (result && !result.ok && result.fieldErrors) setFieldErrors(result.fieldErrors);
    setSending(false);
    requestAnimationFrame(() => summaryRef.current?.focus());
  }

  const fieldText = (name: string) => supportFieldText(dict, fieldErrors[name]);
  const subjectError = fieldText("subject");
  const contentError = fieldText("content");
  const categoryError = fieldText("category");
  const orderError = fieldText("relatedOrderId");
  const tooLong = content.length > SUPPORT_MESSAGE_MAX_LENGTH;

  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      {error ? (
        <div ref={summaryRef} tabIndex={-1} role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive-text">
          <p className="font-medium">{t.supportErrorSummary}</p>
          <p>{error}{" "}{content ? t.supportDraftKept : null}</p>
        </div>
      ) : null}

      <div>
        <label htmlFor="support-subject" className="mb-1.5 block text-sm font-medium">{t.supportSubjectLabel}</label>
        <Input
          id="support-subject" name="subject" dir="auto" value={subject} autoComplete="off"
          onChange={(event) => { setSubject(event.target.value); remember({ subject: event.target.value }); }}
          aria-invalid={subjectError ? true : undefined}
          aria-describedby={subjectError ? "support-subject-hint support-subject-error" : "support-subject-hint"}
          disabled={sending} required
        />
        <p id="support-subject-hint" className="mt-1 text-xs text-muted-foreground">{t.supportSubjectHint} ({formatNumber(locale, subject.length)} / {formatNumber(locale, SUPPORT_SUBJECT_MAX_LENGTH)})</p>
        {subjectError ? <p id="support-subject-error" className="mt-1 text-sm text-destructive-text">{subjectError}</p> : null}
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label htmlFor="support-category" className="mb-1.5 block text-sm font-medium">{t.supportCategoryLabel}</label>
          <Select
            id="support-category" name="category" value={category} disabled={sending}
            onChange={(event) => { setCategory(event.target.value); remember({ category: event.target.value }); }}
            aria-invalid={categoryError ? true : undefined}
            aria-describedby={categoryError ? "support-category-error" : undefined}
          >
            {SUPPORT_CATEGORIES.map((value) => <option key={value} value={value}>{enumLabel(locale, "supportCategory", value)}</option>)}
          </Select>
          {categoryError ? <p id="support-category-error" className="mt-1 text-sm text-destructive-text">{categoryError}</p> : null}
        </div>
        <div>
          <label htmlFor="support-order" className="mb-1.5 block text-sm font-medium">{t.supportOrderLabel}</label>
          <Select
            id="support-order" name="relatedOrderId" value={orderId} disabled={sending}
            onChange={(event) => { setOrderId(event.target.value); remember({ orderId: event.target.value }); }}
            aria-invalid={orderError ? true : undefined}
            aria-describedby={orderError ? "support-order-error" : undefined}
          >
            <option value="">{t.supportOrderNone}</option>
            {orders.map((order) => (
              <option key={order.id} value={order.id}>{formatMessage(t.supportOrderOption, { order: order.orderNumber, date: formatDate(locale, order.createdAt) })}</option>
            ))}
          </Select>
          {orderError ? <p id="support-order-error" className="mt-1 text-sm text-destructive-text">{orderError}</p> : null}
        </div>
      </div>

      <div>
        <label htmlFor="support-message" className="mb-1.5 block text-sm font-medium">{t.supportMessageLabel}</label>
        <Textarea
          id="support-message" name="content" dir="auto" value={content} disabled={sending} required className="min-h-40"
          onChange={(event) => { setContent(event.target.value); remember({ content: event.target.value }); }}
          aria-invalid={contentError || tooLong ? true : undefined}
          aria-describedby={contentError ? "support-message-hint support-message-error" : "support-message-hint"}
        />
        <div className="mt-1 flex flex-wrap justify-between gap-2">
          <p id="support-message-hint" className="text-xs text-muted-foreground">{t.supportMessageHint}</p>
          <p className={`text-xs ${tooLong ? "text-destructive-text" : "text-muted-foreground"}`}>
            {formatMessage(t.supportCharCount, { count: formatNumber(locale, content.length), max: formatNumber(locale, SUPPORT_MESSAGE_MAX_LENGTH) })}
          </p>
        </div>
        {contentError ? <p id="support-message-error" className="mt-1 text-sm text-destructive-text">{contentError}</p> : null}
      </div>

      <Button type="submit" disabled={sending}>{sending ? t.supportSending : t.supportSubmit}</Button>
    </form>
  );
}
