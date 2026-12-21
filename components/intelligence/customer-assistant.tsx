"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { CustomerStrings } from "@/lib/intelligence/ui-strings";

type Line = { id: string; role: "user" | "assistant"; content: string };
type Availability = "in_stock" | "low_stock" | "out_of_stock";
type Reference = { slug: string; name: string; url: string; brand: string; priceFromCents: number; priceToCents: number; availability: Availability };
type Context = { type: "product" | "category"; slug: string; label: string };

// These APIs never redirect. A redirect is the proxy sending an ended sign-in to the sign-in page: do not follow it (following a 307 would
// re-POST the customer's message to that page).
const NO_FOLLOW = { redirect: "manual" } as const;
const signedOut = (response: Response) => response.type === "opaqueredirect" || response.status === 401;

/**
 * Track B / AI-2 Customer AI surface (feature-flagged by the pages that render it).
 *
 * Sent to the server: `{ message, context?: { type, slug } }` (plus `conversationId` for signed-in customers). Never a title, price, stock,
 * role, user id or assistant name: the server resolves the page itself and would reject extras. Everything rendered is React-escaped text:
 * no HTML injection path. Product cards come from the `references` the SERVER built from tool results; links are the server's
 * `/product/{slug}` URLs, never taken from the model's text. Money is formatted with integer arithmetic only.
 */
export function formatMoney(cents: number, locale: "en" | "ar"): string {
  const tag = locale === "ar" ? "ar-EG" : "en-EG";
  const whole = new Intl.NumberFormat(tag).format(Math.trunc(cents / 100));
  const fraction = new Intl.NumberFormat(tag, { minimumIntegerDigits: 2, useGrouping: false }).format(cents % 100);
  return `${whole}${locale === "ar" ? "٫" : "."}${fraction}`;
}

export function CustomerAssistant(props: { strings: CustomerStrings; locale: "en" | "ar"; anonymous: boolean; context: Context | null; showFakeProviderNotice: boolean }) {
  const { strings, locale, anonymous } = props;
  const [lines, setLines] = useState<Line[]>([]);
  const [references, setReferences] = useState<Reference[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [context, setContext] = useState<Context | null>(props.context);
  const [draft, setDraft] = useState("");
  // `busy` covers every operation that changes the conversation (restoring history, sending, deleting): one at a time, so a late
  // response can never overwrite or wipe a newer message. The ref closes the gap before React re-renders the disabled controls.
  const [busy, setBusy] = useState<"restoring" | "sending" | "deleting" | null>("restoring");
  const lock = useRef(false);
  const refocus = useRef(false);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const counter = useRef(0);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);

  const pending = busy === "sending";
  const disabled = busy !== null;

  // Navigating between pages on this route keeps the component mounted: follow the server-verified context of the CURRENT page.
  const contextKey = props.context ? `${props.context.type}:${props.context.slug}` : "";
  const [seenContextKey, setSeenContextKey] = useState(contextKey);
  if (contextKey !== seenContextKey) {
    setSeenContextKey(contextKey);
    setContext(props.context);
    setReferences([]);
  }

  const chatUrl = anonymous ? "/api/ai/public/chat" : "/api/ai/customer/chat";
  const errorText = errorCode ? (strings.errors[errorCode] ?? strings.errors.internal) : null;

  // Restore on load: an anonymous visitor's own cookie-bound chat, or a signed-in customer's most recent conversation.
  // Product cards are not restored (they are not stored; see docs/customer-intelligence.md).
  useEffect(() => {
    let cancelled = false;
    async function read<T>(url: string): Promise<T> {
      const response = await fetch(url, NO_FOLLOW);
      if (!response.ok) throw new Error(signedOut(response) ? "unauthenticated" : "history_unavailable");
      return (await response.json()) as T;
    }
    type Stored = { messages: Array<{ id: string; role: "USER" | "ASSISTANT"; content: string }> };
    async function restore() {
      let stored: Stored | null = null;
      let id: string | null = null;
      if (anonymous) {
        stored = await read<Stored>("/api/ai/public/session");
      } else {
        const list = await read<{ conversations: Array<{ id: string }> }>("/api/ai/customer/conversations");
        id = list.conversations[0]?.id ?? null;
        if (id) stored = await read<Stored>(`/api/ai/customer/conversations/${id}`);
      }
      if (cancelled || !stored) return;
      setConversationId(id);
      setLines(stored.messages.map((m) => ({ id: m.id, role: m.role === "USER" ? "user" : "assistant", content: m.content })));
    }
    restore()
      .catch((error: Error) => { if (!cancelled) setErrorCode(error.message === "unauthenticated" ? "unauthenticated" : "history_unavailable"); })
      .finally(() => { if (!cancelled) setBusy(null); });
    return () => { cancelled = true; };
  }, [anonymous]);

  // Focus returns to the input after an action, once it is enabled again (focusing a disabled field does nothing).
  useEffect(() => {
    if (busy === null && refocus.current) {
      refocus.current = false;
      inputRef.current?.focus();
    }
  }, [busy]);

  useEffect(() => { endRef.current?.scrollIntoView?.({ block: "nearest" }); }, [lines.length, pending]);

  async function exclusive(kind: "sending" | "deleting", run: () => Promise<void>) {
    if (lock.current || busy !== null) return;
    lock.current = true;
    setBusy(kind);
    setErrorCode(null);
    try {
      await run();
    } finally {
      lock.current = false;
      refocus.current = true;
      setBusy(null);
    }
  }

  async function send(text?: string) {
    const message = (text ?? draft).trim();
    if (!message) return;
    await exclusive("sending", async () => {
      try {
        const body: Record<string, unknown> = { message };
        if (!anonymous && conversationId) body.conversationId = conversationId;
        if (context) body.context = { type: context.type, slug: context.slug };
        const response = await fetch(chatUrl, { ...NO_FOLLOW, method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        const data = (await response.json().catch(() => null)) as { conversationId?: string | null; reply?: { id: string; content: string }; references?: Reference[]; error?: { code?: string } } | null;
        if (!response.ok || !data?.reply) {
          // An expired or deleted conversation must not be retried for ever: the next send starts a new one.
          if (data?.error?.code === "not_found") setConversationId(null);
          setErrorCode(signedOut(response) ? "unauthenticated" : data?.error?.code || "internal");
          return;
        }
        counter.current += 1;
        setLines((previous) => [...previous, { id: `u${counter.current}`, role: "user", content: message }, { id: data.reply!.id, role: "assistant", content: data.reply!.content }]);
        setReferences(Array.isArray(data.references) ? data.references : []);
        if (!anonymous && data.conversationId) setConversationId(data.conversationId);
        setDraft("");
      } catch {
        setErrorCode("provider_unavailable");
      }
    });
  }

  function reset() {
    setLines([]);
    setReferences([]);
    setConversationId(null);
  }

  /** Signed-in only: leave the current conversation stored (it expires by retention) and start an empty one. */
  function startNewChat() {
    if (busy !== null) return;
    reset();
    setErrorCode(null);
    inputRef.current?.focus();
  }

  /** Permanently delete. The screen is cleared only when the server confirms (404 means it is already gone). */
  async function erase() {
    const url = anonymous ? "/api/ai/public/session" : conversationId ? `/api/ai/customer/conversations/${conversationId}` : null;
    if (!url) return;
    await exclusive("deleting", async () => {
      try {
        const response = await fetch(url, { ...NO_FOLLOW, method: "DELETE" });
        if (response.ok || response.status === 404) reset();
        else setErrorCode(signedOut(response) ? "unauthenticated" : "delete_failed");
      } catch {
        setErrorCode("delete_failed");
      }
    });
  }

  return (
    <div dir={locale === "ar" ? "rtl" : "ltr"} lang={locale} className="space-y-4">
      <p className="text-sm text-muted-foreground">{strings.intro}</p>
      <p className="rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground" role="note">
        {strings.previewNotice}
        {props.showFakeProviderNotice ? ` ${strings.fakeProviderNotice}` : ""}
      </p>
      {anonymous ? (
        <p className="rounded-lg border bg-muted/40 p-3 text-sm" role="note">
          {strings.anonymousNotice}{" "}
          <Link href="/auth/signin?callbackUrl=/account/assistant" className="font-medium underline underline-offset-4">{strings.signInForOrders}</Link>
        </p>
      ) : null}

      {context ? (
        <p className="flex flex-wrap items-center gap-2 rounded-lg border bg-card p-3 text-sm">
          <span className="text-muted-foreground">{strings.contextLabel}:</span>
          <Link href={context.type === "product" ? `/product/${context.slug}` : `/categories/${context.slug}`} className="min-w-0 break-words font-medium underline underline-offset-4"><bdi>{context.label}</bdi></Link>
          <Button type="button" variant="outline" size="sm" onClick={() => setContext(null)}>{strings.clearContext}</Button>
        </p>
      ) : null}

      <ol className="space-y-3" aria-live="polite" aria-busy={disabled} aria-label={strings.title}>
        {busy === "restoring" ? <li className="text-sm text-muted-foreground" role="status">{strings.loadingHistory}</li> : lines.length === 0 ? (
          <li className="space-y-2 text-sm text-muted-foreground">
            <span>{strings.empty}</span>
            <ul className="flex flex-wrap gap-2">
              {strings.starters.map((starter) => (
                <li key={starter} className="max-w-full">
                  <Button type="button" variant="outline" size="sm" className="h-auto max-w-full shrink whitespace-normal py-1.5 text-start" onClick={() => send(starter)} disabled={disabled}>{starter}</Button>
                </li>
              ))}
            </ul>
          </li>
        ) : null}
        {lines.map((line) => (
          <li key={line.id} className="rounded-lg border bg-card p-3 text-sm">
            <p className="mb-1 text-xs font-semibold text-muted-foreground">{line.role === "user" ? strings.you : strings.assistant}</p>
            <p dir="auto" className="whitespace-pre-wrap break-words text-start">{line.content}</p>
          </li>
        ))}
        {pending ? <li className="text-sm text-muted-foreground" role="status">{strings.thinking}</li> : null}
      </ol>

      {references.length > 0 ? (
        <section aria-label={strings.productsHeading} className="space-y-2">
          <h3 className="text-sm font-semibold">{strings.productsHeading}</h3>
          <ul className="grid gap-2 sm:grid-cols-2">
            {references.map((ref) => (
              <li key={ref.slug} className="rounded-lg border bg-card p-3 text-sm">
                <Link href={ref.url} className="block break-words font-medium underline underline-offset-4"><bdi>{ref.name}</bdi></Link>
                <p className="break-words text-muted-foreground"><bdi>{ref.brand}</bdi></p>
                <p>
                  {strings.priceFrom} <span className="font-semibold">{formatMoney(ref.priceFromCents, locale)} {strings.currency}</span>
                </p>
                <p className={ref.availability === "out_of_stock" ? "text-destructive" : "text-muted-foreground"}>{strings.availability[ref.availability]}</p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {errorText ? (
        <p role="alert" className="text-sm text-destructive">
          {errorText}
        </p>
      ) : null}

      <div className="space-y-2">
        <Textarea
          ref={inputRef}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void send(); }
          }}
          placeholder={strings.placeholder}
          maxLength={2000}
          aria-label={strings.placeholder}
          disabled={disabled}
        />
        <div className="flex flex-wrap gap-2">
          <Button type="button" onClick={() => void send()} disabled={disabled || draft.trim().length === 0}>{pending ? strings.sending : strings.send}</Button>
          {anonymous ? null : <Button type="button" variant="outline" onClick={startNewChat} disabled={disabled || lines.length === 0}>{strings.newChat}</Button>}
          <Button type="button" variant="ghost" onClick={() => void erase()} disabled={disabled || lines.length === 0}>{anonymous ? strings.eraseChat : strings.deleteChat}</Button>
        </div>
      </div>
      <div ref={endRef} />
    </div>
  );
}
