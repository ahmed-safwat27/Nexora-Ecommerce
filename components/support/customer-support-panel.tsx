"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { LifeBuoyIcon, SendIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { markCustomerConversationReadAction, sendCustomerMessageAction } from "@/lib/actions/support.actions";
import { SUPPORT_POLL_INTERVAL_MS } from "@/lib/support";
import { SupportMessageList, type SupportMessageItem } from "@/components/support/support-message-list";

type ConversationSummary = { id: string; status: "OPEN" | "CLOSED"; unreadCount: number } | null;
type ConversationResponse = { conversation: ConversationSummary; messages: SupportMessageItem[]; hasMore: boolean };

function mergeMessages(existing: SupportMessageItem[], incoming: SupportMessageItem[]): SupportMessageItem[] {
  const byId = new Map(existing.map((message) => [message.id, message]));
  for (const message of incoming) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export default function CustomerSupportPanel() {
  const [messages, setMessages] = useState<SupportMessageItem[]>([]);
  const [conversation, setConversation] = useState<ConversationSummary>(null);
  const [hasMore, setHasMore] = useState(false);
  const [status, setStatus] = useState<"loading" | "ready">("loading");
  const [loadingMore, setLoadingMore] = useState(false);
  const [content, setContent] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const pollInFlightRef = useRef(false);

  const fetchLatest = useCallback(() => {
    if (pollInFlightRef.current) return; // avoid overlapping polls
    pollInFlightRef.current = true;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    fetch("/api/support/conversation", { signal: controller.signal })
      .then((response) => (response.ok ? (response.json() as Promise<ConversationResponse>) : null))
      .then((data) => {
        if (!data || abortRef.current !== controller) return;
        setConversation(data.conversation);
        setMessages((prev) => mergeMessages(prev, data.messages));
        setHasMore((prev) => (prev ? prev : data.hasMore));
      })
      .catch((fetchError: unknown) => {
        if (fetchError instanceof DOMException && fetchError.name === "AbortError") return;
        // Silent, matching components/admin/notification-bell.tsx: a missed
        // poll just means slightly stale content until the next tick.
      })
      .finally(() => {
        pollInFlightRef.current = false;
        setStatus("ready");
      });
  }, []);

  useEffect(() => {
    fetchLatest();
    const interval = setInterval(fetchLatest, SUPPORT_POLL_INTERVAL_MS);
    return () => {
      clearInterval(interval);
      abortRef.current?.abort();
    };
  }, [fetchLatest]);

  // Mark the conversation read once we know it exists, and again whenever
  // the Admin's unread-for-customer count changes (a new reply arrived).
  useEffect(() => {
    if (conversation && conversation.unreadCount > 0) {
      void markCustomerConversationReadAction();
    }
  }, [conversation]);

  async function loadMore() {
    const oldest = messages[0];
    if (!oldest || loadingMore) return;
    setLoadingMore(true);
    try {
      const response = await fetch(`/api/support/conversation?before=${encodeURIComponent(oldest.createdAt)}`);
      if (response.ok) {
        const data = (await response.json()) as ConversationResponse;
        setMessages((prev) => mergeMessages(prev, data.messages));
        setHasMore(data.hasMore);
      }
    } finally {
      setLoadingMore(false);
    }
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = content.trim();
    if (!trimmed || sending) return;
    setSending(true);
    setError(null);

    const formData = new FormData();
    formData.set("content", trimmed);
    const result = await sendCustomerMessageAction(formData);

    if (result.success) {
      setContent("");
      fetchLatest();
    } else {
      setError(result.message ?? "Could not send your message.");
    }
    setSending(false);
  }

  const isClosed = conversation?.status === "CLOSED";

  return (
    <section className="flex h-[32rem] max-h-[70vh] flex-col rounded-xl border bg-card">
      <header className="flex items-center gap-2 border-b px-4 py-3">
        <LifeBuoyIcon className="size-4 text-primary" aria-hidden="true" />
        <div>
          <h2 className="font-semibold">Support</h2>
          <p className="text-xs text-muted-foreground">
            {isClosed ? "This conversation is closed. Sending a message will reopen it." : "Our team typically replies within a day."}
          </p>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {status === "loading" ? (
          <p className="text-sm text-muted-foreground">Loading conversation…</p>
        ) : messages.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            You haven&apos;t contacted support yet. Send a message below to start a conversation.
          </p>
        ) : (
          <SupportMessageList
            messages={messages}
            ownRole="CUSTOMER"
            otherPartyLabel="Support team"
            hasMore={hasMore}
            loadingMore={loadingMore}
            onLoadMore={loadMore}
          />
        )}
      </div>

      <form onSubmit={handleSubmit} className="border-t p-3">
        <label htmlFor="support-message" className="sr-only">
          Type your message
        </label>
        <div className="flex items-end gap-2">
          <Textarea
            id="support-message"
            name="content"
            value={content}
            onChange={(event) => setContent(event.target.value)}
            placeholder="Type your message…"
            maxLength={2000}
            className="min-h-16"
            disabled={sending}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
          />
          <Button type="submit" disabled={sending || !content.trim()} aria-label="Send message">
            <SendIcon />
            <span className="hidden sm:inline">Send</span>
          </Button>
        </div>
        {error ? (
          <p role="alert" className="mt-2 text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </form>
    </section>
  );
}
