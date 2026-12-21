"use client";

import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { ChatStrings } from "@/lib/intelligence/ui-strings";

type Assistant = "customer" | "admin";
type Line = { id: string; role: "user" | "assistant"; content: string };

/**
 * Track B / AI-1 minimal chat surface (feature-flagged; the pages that render it return 404 when disabled).
 *
 * It sends only `{ message, conversationId? }`: no role, user id or assistant name is in the body, and the server would
 * reject one. Messages are rendered as plain text (React escapes them); there is no HTML injection path.
 */
export function ChatPanel({ assistant, strings, showFakeProviderNotice }: { assistant: Assistant; strings: ChatStrings; showFakeProviderNotice: boolean }) {
  const [lines, setLines] = useState<Line[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const counter = useRef(0);

  const base = `/api/ai/${assistant}`;
  const errorText = errorCode ? (strings.errors[errorCode] ?? strings.errors.internal) : null;

  async function send() {
    const message = draft.trim();
    if (!message || pending) return;
    setPending(true);
    setErrorCode(null);
    try {
      const response = await fetch(`${base}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(conversationId ? { conversationId, message } : { message }),
      });
      const data = (await response.json().catch(() => null)) as
        | { conversationId: string; reply: { id: string; content: string } }
        | { error?: { code?: string } }
        | null;
      if (!response.ok || !data || !("reply" in data)) {
        setErrorCode((data && "error" in data && data.error?.code) || "internal");
        return;
      }
      counter.current += 1;
      setLines((previous) => [
        ...previous,
        { id: `u${counter.current}`, role: "user", content: message },
        { id: data.reply.id, role: "assistant", content: data.reply.content },
      ]);
      setConversationId(data.conversationId);
      setDraft("");
    } catch {
      setErrorCode("provider_unavailable");
    } finally {
      setPending(false);
    }
  }

  async function remove() {
    if (conversationId) {
      await fetch(`${base}/conversations/${conversationId}`, { method: "DELETE" }).catch(() => undefined);
    }
    setLines([]);
    setConversationId(null);
    setErrorCode(null);
  }

  return (
    <div className="space-y-4">
      <p className="rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground" role="note">
        {strings.previewNotice}
        {showFakeProviderNotice ? ` ${strings.fakeProviderNotice}` : ""}
      </p>

      <ol className="space-y-3" aria-live="polite" aria-label={strings.title[assistant]}>
        {lines.length === 0 ? <li className="text-sm text-muted-foreground">{strings.empty}</li> : null}
        {lines.map((line) => (
          <li key={line.id} className="rounded-lg border bg-card p-3 text-sm">
            <p className="mb-1 text-xs font-semibold text-muted-foreground">{line.role === "user" ? strings.you : strings.assistant}</p>
            <p className="whitespace-pre-wrap break-words">{line.content}</p>
          </li>
        ))}
      </ol>

      {errorText ? (
        <p role="alert" className="text-sm text-destructive">
          {errorText}
        </p>
      ) : null}

      <div className="space-y-2">
        <Textarea
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={strings.placeholder}
          maxLength={2000}
          aria-label={strings.placeholder}
          disabled={pending}
        />
        <div className="flex flex-wrap gap-2">
          <Button type="button" onClick={send} disabled={pending || draft.trim().length === 0}>
            {pending ? strings.sending : strings.send}
          </Button>
          <Button type="button" variant="outline" onClick={remove} disabled={pending || lines.length === 0}>
            {conversationId ? strings.deleteConversation : strings.newConversation}
          </Button>
        </div>
      </div>
    </div>
  );
}
