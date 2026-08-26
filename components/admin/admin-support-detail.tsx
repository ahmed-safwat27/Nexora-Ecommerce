"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { SendIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { closeConversationAction, markAdminConversationReadAction, reopenConversationAction, sendAdminReplyAction } from "@/lib/actions/support.actions";
import { SUPPORT_POLL_INTERVAL_MS } from "@/lib/support";
import { SupportMessageList, type SupportMessageItem } from "@/components/support/support-message-list";

type ConversationDetail = {
  id: string;
  status: "OPEN" | "CLOSED";
  unreadCount: number;
  customer: { name: string | null; email: string };
};
type DetailResponse = { conversation: ConversationDetail; messages: SupportMessageItem[]; hasMore: boolean };

function mergeMessages(existing: SupportMessageItem[], incoming: SupportMessageItem[]): SupportMessageItem[] {
  const byId = new Map(existing.map((message) => [message.id, message]));
  for (const message of incoming) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export default function AdminSupportDetail({
  conversationId,
  initialCustomer,
}: {
  conversationId: string;
  initialCustomer: { name: string | null; email: string };
}) {
  const [messages, setMessages] = useState<SupportMessageItem[]>([]);
  const [conversation, setConversation] = useState<ConversationDetail | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [status, setStatus] = useState<"loading" | "ready">("loading");
  const [loadingMore, setLoadingMore] = useState(false);
  const [content, setContent] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const pollInFlightRef = useRef(false);

  const fetchLatest = useCallback(() => {
    if (pollInFlightRef.current) return;
    pollInFlightRef.current = true;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    fetch(`/api/support/admin/conversations/${conversationId}`, { signal: controller.signal })
      .then((response) => (response.ok ? (response.json() as Promise<DetailResponse>) : null))
      .then((data) => {
        if (!data || abortRef.current !== controller) return;
        setConversation(data.conversation);
        setMessages((prev) => mergeMessages(prev, data.messages));
        setHasMore((prev) => (prev ? prev : data.hasMore));
      })
      .catch((fetchError: unknown) => {
        if (fetchError instanceof DOMException && fetchError.name === "AbortError") return;
      })
      .finally(() => {
        pollInFlightRef.current = false;
        setStatus("ready");
      });
  }, [conversationId]);

  useEffect(() => {
    fetchLatest();
    const interval = setInterval(fetchLatest, SUPPORT_POLL_INTERVAL_MS);
    return () => {
      clearInterval(interval);
      abortRef.current?.abort();
    };
  }, [fetchLatest]);

  useEffect(() => {
    if (conversation && conversation.unreadCount > 0) {
      const formData = new FormData();
      formData.set("conversationId", conversationId);
      void markAdminConversationReadAction(formData);
    }
  }, [conversation, conversationId]);

  async function loadMore() {
    const oldest = messages[0];
    if (!oldest || loadingMore) return;
    setLoadingMore(true);
    try {
      const response = await fetch(`/api/support/admin/conversations/${conversationId}?before=${encodeURIComponent(oldest.createdAt)}`);
      if (response.ok) {
        const data = (await response.json()) as DetailResponse;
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
    formData.set("conversationId", conversationId);
    formData.set("content", trimmed);
    const result = await sendAdminReplyAction(formData);

    if (result.success) {
      setContent("");
      fetchLatest();
    } else {
      setError(result.message ?? "Could not send the reply.");
    }
    setSending(false);
  }

  async function toggleStatus() {
    const formData = new FormData();
    formData.set("conversationId", conversationId);
    if (conversation?.status === "CLOSED") {
      await reopenConversationAction(formData);
    } else {
      await closeConversationAction(formData);
    }
    fetchLatest();
  }

  const customer = conversation?.customer ?? initialCustomer;
  const isClosed = conversation?.status === "CLOSED";

  return (
    <section className="flex h-[34rem] max-h-[75vh] flex-col rounded-xl border bg-card">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
        <div>
          <h2 className="font-semibold">{customer.name ?? customer.email}</h2>
          <p className="text-xs text-muted-foreground">{customer.email}</p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={toggleStatus}>
          {isClosed ? "Reopen" : "Close conversation"}
        </Button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {status === "loading" ? (
          <p className="text-sm text-muted-foreground">Loading conversation…</p>
        ) : messages.length === 0 ? (
          <p className="text-sm text-muted-foreground">No messages yet.</p>
        ) : (
          <SupportMessageList
            messages={messages}
            ownRole="ADMIN"
            otherPartyLabel={customer.name ?? customer.email}
            hasMore={hasMore}
            loadingMore={loadingMore}
            onLoadMore={loadMore}
          />
        )}
      </div>

      <form onSubmit={handleSubmit} className="border-t p-3">
        <label htmlFor="admin-reply" className="sr-only">
          Type your reply
        </label>
        <div className="flex items-end gap-2">
          <Textarea
            id="admin-reply"
            name="content"
            value={content}
            onChange={(event) => setContent(event.target.value)}
            placeholder={isClosed ? "Example: I am reopening this conversation to help you…" : "Example: Thanks for contacting us. How can I help?"}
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
          <Button type="submit" disabled={sending || !content.trim()} aria-label="Send reply">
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
