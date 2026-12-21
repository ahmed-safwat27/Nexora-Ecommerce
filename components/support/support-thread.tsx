"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SendIcon } from "lucide-react";

import { useT } from "@/components/shared/locale-provider";
import { useVisiblePolling } from "@/components/support/use-visible-polling";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { formatDateTime, formatNumber } from "@/lib/format";
import { clearDraft, newIdempotencyKey, readDraft, supportErrorText, supportFieldText, writeDraft } from "@/lib/support/client";
import { SUPPORT_MESSAGE_MAX_LENGTH, SUPPORT_THREAD_POLL_INTERVAL_MS, type SupportResult, type SupportSenderRole, type SupportStatus } from "@/lib/support/model";
import { adminCanReply, customerCanReply } from "@/lib/support/state-machine";

export type ThreadMessage = { id: string; seq: number; senderRole: SupportSenderRole; content: string; createdAt: string; authorName?: string | null };
export type ThreadMeta = { status: SupportStatus; canReply: boolean };

type Audience = "customer" | "admin";
type ServerAction<T> = (raw: unknown) => Promise<SupportResult<T>>;

type PollPayload = {
  conversation: { status: SupportStatus; canReply: boolean; customerReadSeq?: number; supportReadSeq?: number };
  messages: ThreadMessage[];
  hasEarlier: boolean;
};

const bySeq = (a: ThreadMessage, b: ThreadMessage) => a.seq - b.seq;

function mergeMessages(existing: ThreadMessage[], incoming: ThreadMessage[]): ThreadMessage[] {
  if (incoming.length === 0) return existing;
  const bySequence = new Map(existing.map((message) => [message.seq, message]));
  for (const message of incoming) bySequence.set(message.seq, message);
  return [...bySequence.values()].sort(bySeq);
}

/**
 * The conversation timeline and its composer, shared by the customer page and the administrator page.
 *
 * - Messages are rendered as PLAIN TEXT (React escapes; `whitespace-pre-wrap` keeps line breaks). Nothing here ever interprets HTML or Markdown.
 * - New messages arrive by polling every 15 s while the tab is visible (never while hidden), via the audience's own authorized route.
 * - The draft and the idempotency key of the current attempt live in sessionStorage, so a failed send, a reload or a lost response
 *   keeps the text, and re-sending the same text re-sends the same key (the server then returns the stored message instead of a second one).
 * - Opening the thread, and new messages from the other side while it is open, move the READ CURSOR of this audience; sending does not.
 */
export function SupportThread({
  audience, conversationId, initialMessages, initialHasEarlier, initialMeta, initialOwnReadSeq, initialOtherReadSeq,
  pollUrl, sendAction, markReadAction, customerLabel,
}: {
  audience: Audience;
  conversationId: string;
  initialMessages: ThreadMessage[];
  initialHasEarlier: boolean;
  initialMeta: ThreadMeta;
  /** How far THIS side had read when the page was rendered (drives the "New" markers and the first mark-read). */
  initialOwnReadSeq: number;
  /** How far the OTHER side has read (administrators see "Seen by customer"; customers are not shown this). */
  initialOtherReadSeq: number;
  pollUrl: string;
  sendAction: ServerAction<{ status: SupportStatus }>;
  markReadAction: ServerAction<{ changed: boolean }>;
  /** Administrator view only: how to label the customer's messages. */
  customerLabel?: string;
}) {
  const { t, locale } = useT();
  const dict = t as unknown as Record<string, string>;
  const otherRole: SupportSenderRole = audience === "customer" ? "ADMIN" : "CUSTOMER";
  const ownRole: SupportSenderRole = audience === "customer" ? "CUSTOMER" : "ADMIN";
  const scope = `${audience}:${conversationId}`;

  // Frozen at mount: marking the thread read re-renders the server page with a larger value, and the "New" markers must stay
  // visible for the whole visit.
  const [readSeqAtOpen] = useState(initialOwnReadSeq);
  const [messages, setMessages] = useState(initialMessages);
  const [hasEarlier, setHasEarlier] = useState(initialHasEarlier);
  const [meta, setMeta] = useState<ThreadMeta>(initialMeta);
  const [otherReadSeq, setOtherReadSeq] = useState(initialOtherReadSeq);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [earlierError, setEarlierError] = useState(false);
  const [pollError, setPollError] = useState(false);

  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const keyRef = useRef<string>("");
  const attemptedRef = useRef(false);
  const markedRef = useRef(initialOwnReadSeq);
  const lastSeqRef = useRef(initialMessages.reduce((max, m) => Math.max(max, m.seq), 0));
  const firstSeqRef = useRef(initialMessages.reduce((min, m) => Math.min(min, m.seq), Number.POSITIVE_INFINITY));

  useEffect(() => {
    lastSeqRef.current = messages.reduce((max, m) => Math.max(max, m.seq), 0);
    firstSeqRef.current = messages.reduce((min, m) => Math.min(min, m.seq), Number.POSITIVE_INFINITY);
  }, [messages]);

  // Restore the draft (and the key of the attempt it belongs to) after hydration; otherwise start a fresh attempt.
  useEffect(() => {
    const saved = readDraft(scope);
    keyRef.current = saved?.key ?? newIdempotencyKey();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time restore from sessionStorage; reading it during render would mismatch hydration
    if (saved?.text) setText(saved.text);
  }, [scope]);

  const applyPayload = useCallback((payload: PollPayload, mode: "append" | "prepend") => {
    setMessages((current) => mergeMessages(current, payload.messages));
    if (mode === "prepend") setHasEarlier(payload.hasEarlier);
    setMeta({ status: payload.conversation.status, canReply: payload.conversation.canReply });
    const other = audience === "admin" ? payload.conversation.customerReadSeq : payload.conversation.supportReadSeq;
    if (typeof other === "number") setOtherReadSeq(other);
  }, [audience]);

  const poll = useCallback(async (): Promise<boolean> => {
    const response = await fetch(`${pollUrl}?afterSeq=${lastSeqRef.current}`, { cache: "no-store", headers: { Accept: "application/json" } });
    if (response.status === 401 || response.status === 403 || response.status === 404) return false;
    if (!response.ok) { setPollError(true); return true; }
    applyPayload((await response.json()) as PollPayload, "append");
    setPollError(false);
    return true;
  }, [pollUrl, applyPayload]);

  useVisiblePolling(poll, SUPPORT_THREAD_POLL_INTERVAL_MS);

  // Advance this side's read cursor to the newest message from the OTHER side that is on screen (and only while the tab is visible).
  const newestIncoming = useMemo(() => messages.reduce((max, m) => (m.senderRole === otherRole ? Math.max(max, m.seq) : max), 0), [messages, otherRole]);
  useEffect(() => {
    if (newestIncoming <= markedRef.current) return;
    const mark = () => {
      if (document.visibilityState !== "visible" || newestIncoming <= markedRef.current) return;
      markedRef.current = newestIncoming;
      void markReadAction({ conversationId, upToSeq: newestIncoming }).then((result) => {
        if (!result.ok) markedRef.current = Math.min(markedRef.current, newestIncoming - 1); // retry on the next change
      }).catch(() => { markedRef.current = Math.min(markedRef.current, newestIncoming - 1); });
    };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [newestIncoming, conversationId, markReadAction]);

  async function loadEarlier() {
    if (loadingEarlier || !Number.isFinite(firstSeqRef.current)) return;
    setLoadingEarlier(true);
    setEarlierError(false);
    try {
      const response = await fetch(`${pollUrl}?beforeSeq=${firstSeqRef.current}`, { cache: "no-store", headers: { Accept: "application/json" } });
      if (!response.ok) throw new Error("earlier");
      applyPayload((await response.json()) as PollPayload, "prepend");
    } catch {
      setEarlierError(true);
    } finally {
      setLoadingEarlier(false);
    }
  }

  function onChange(value: string) {
    setText(value);
    setFieldError(null);
    setNotice(null);
    // Editing after a failed attempt is a NEW attempt: a reused key with different content would be refused as a conflict.
    if (attemptedRef.current) { keyRef.current = newIdempotencyKey(); attemptedRef.current = false; }
    if (value) writeDraft(scope, { text: value, key: keyRef.current }); else clearDraft(scope);
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending) return;
    if (!text.trim()) { setFieldError(supportFieldText(dict, "MESSAGE_REQUIRED")); return; }
    setSending(true);
    setError(null);
    setFieldError(null);
    setNotice(null);
    attemptedRef.current = true;
    writeDraft(scope, { text, key: keyRef.current });
    let result: SupportResult<{ status: SupportStatus }> | null = null;
    try {
      result = await sendAction({ conversationId, content: text, idempotencyKey: keyRef.current });
    } catch {
      result = null; // network failure: the text and the key are kept, so a retry is safe
    }
    if (result?.ok) {
      clearDraft(scope);
      keyRef.current = newIdempotencyKey();
      attemptedRef.current = false;
      setText("");
      setNotice(dict.supportReplySent);
      const status = result.data.status;
      setMeta({ status, canReply: audience === "customer" ? customerCanReply(status) : adminCanReply(status) });
      try { await poll(); } catch { /* the next poll picks it up */ }
    } else if (result) {
      setError(supportErrorText(dict, result.code));
      setFieldError(supportFieldText(dict, result.fieldErrors?.content));
    } else {
      setError(dict.supportErrUnavailable);
    }
    setSending(false);
  }

  const tooLong = text.length > SUPPORT_MESSAGE_MAX_LENGTH;
  const lastOwnSeq = useMemo(() => messages.reduce((max, m) => (m.senderRole === ownRole ? Math.max(max, m.seq) : max), 0), [messages, ownRole]);

  return (
    <div className="space-y-4">
      <section aria-labelledby={`thread-${conversationId}`} className="rounded-xl border bg-card">
        <div className="flex items-center justify-between gap-2 border-b px-4 py-3">
          <h2 id={`thread-${conversationId}`} className="font-semibold">{t.supportMessagesHeading}</h2>
          <p className="text-xs text-muted-foreground">{t.supportThreadLive}</p>
        </div>
        <div className="px-4 py-4">
          {hasEarlier ? (
            <div className="mb-4 flex flex-col items-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={loadEarlier} disabled={loadingEarlier}>
                {loadingEarlier ? t.supportEarlierLoading : t.supportEarlier}
              </Button>
              {earlierError ? <p role="alert" className="text-sm text-destructive-text">{t.supportEarlierError}</p> : null}
            </div>
          ) : null}
          {messages.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t.supportNoMessages}</p>
          ) : (
            // The live region is a wrapper, NOT the <ol>: a `role` on the list element replaces its list semantics and leaves every
            // <li> outside any list (axe `listitem`, WCAG 1.3.1), so screen readers would lose "list, N items".
            <div role="log" aria-live="polite" aria-relevant="additions">
            <ol className="flex flex-col gap-4">
              {messages.map((message) => {
                const own = message.senderRole === ownRole;
                const isNew = message.senderRole === otherRole && message.seq > readSeqAtOpen;
                const author = message.senderRole === "CUSTOMER"
                  ? (audience === "customer" ? t.supportYouLabel : customerLabel || t.supportCustomerHeading)
                  : (audience === "admin" ? message.authorName || t.supportTeamLabel : t.supportTeamLabel);
                const seen = audience === "admin" && own && message.seq === lastOwnSeq && otherReadSeq >= message.seq;
                return (
                  <li key={message.id} className={`flex flex-col ${own ? "items-end" : "items-start"}`}>
                    <div
                      dir="auto"
                      className={`max-w-[92%] rounded-xl px-3.5 py-2.5 text-sm leading-relaxed break-words whitespace-pre-wrap sm:max-w-[75%] ${own ? "bg-primary text-primary-foreground" : "bg-muted text-foreground"}`}
                    >
                      {message.content}
                    </div>
                    <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-xs text-muted-foreground">
                      <span>{author}</span>
                      <time dateTime={message.createdAt}>{formatDateTime(locale, message.createdAt)}</time>
                      {isNew ? <Badge variant="info">{t.supportNewBadge}</Badge> : null}
                      {seen ? <span>{t.supportCustomerSeenLabel}</span> : null}
                    </p>
                  </li>
                );
              })}
            </ol>
            </div>
          )}
          {pollError ? <p role="status" className="mt-4 text-sm text-muted-foreground">{t.supportPollError}</p> : null}
        </div>
      </section>

      {renderComposer()}
    </div>
  );

  // A plain render function, NOT a nested component: a component declared inside render gets a new identity every render, which would
  // remount the textarea (and drop focus) on every keystroke.
  function renderComposer() {
    if (!meta.canReply) {
      if (audience === "customer") {
        return (
          <div className="rounded-xl border bg-muted/40 p-4 text-sm">
            <p>{t.supportClosedNote2}</p>
            <Link href="/account/support/new" className={buttonVariants({ className: "mt-3" })}>{t.supportStartNew}</Link>
          </div>
        );
      }
      return <p className="rounded-xl border bg-muted/40 p-4 text-sm">{t.supportAdminReopenToReply}</p>;
    }
    const textId = `reply-${conversationId}`;
    const describedBy = [fieldError ? `${textId}-error` : null, `${textId}-count`].filter(Boolean).join(" ");
    return (
      <form onSubmit={submit} noValidate className="rounded-xl border bg-card p-4">
        {audience === "customer" && meta.status === "RESOLVED" ? <p className="mb-3 text-sm text-muted-foreground">{t.supportResolvedNote}</p> : null}
        <label htmlFor={textId} className="mb-1.5 block text-sm font-medium">{audience === "admin" ? t.supportAdminReplyLabel : t.supportReplyLabel}</label>
        {audience === "admin" ? <p className="mb-2 text-xs text-muted-foreground">{t.supportAdminReplyHint}</p> : null}
        <Textarea
          id={textId}
          name="content"
          dir="auto"
          value={text}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); }
          }}
          aria-invalid={fieldError || tooLong ? true : undefined}
          aria-describedby={describedBy}
          disabled={sending}
          className="min-h-28"
        />
        <div className="mt-2 flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            {fieldError ? <p id={`${textId}-error`} role="alert" className="text-sm text-destructive-text">{fieldError}</p> : null}
            {error ? <p role="alert" className="text-sm text-destructive-text">{error}{" "}{text ? t.supportDraftKept : null}</p> : null}
            {notice ? <p role="status" className="text-sm text-success-text">{notice}</p> : null}
          </div>
          <p id={`${textId}-count`} className={`text-xs ${tooLong ? "text-destructive-text" : "text-muted-foreground"}`}>
            {String(t.supportCharCount).replace("{count}", formatNumber(locale, text.length)).replace("{max}", formatNumber(locale, SUPPORT_MESSAGE_MAX_LENGTH))}
          </p>
        </div>
        <div className="mt-3 flex justify-end">
          <Button type="submit" disabled={sending || !text.trim()}>
            <SendIcon aria-hidden="true" className="rtl:-scale-x-100" />
            {sending ? t.supportSending : t.supportReplySend}
          </Button>
        </div>
      </form>
    );
  }
}
