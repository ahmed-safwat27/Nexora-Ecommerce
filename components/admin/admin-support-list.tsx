"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { InboxIcon } from "lucide-react";

import { buttonVariants } from "@/components/ui/button";
import { formatSupportTime, SUPPORT_POLL_INTERVAL_MS } from "@/lib/support";
import { cn } from "@/lib/utils";

type ConversationRow = {
  id: string;
  status: "OPEN" | "CLOSED";
  lastMessageAt: string;
  lastMessagePreview: string | null;
  adminUnreadCount: number;
  customer: { name: string | null; email: string };
};

type StatusFilter = "ALL" | "OPEN" | "CLOSED";

export default function AdminSupportList() {
  const [conversations, setConversations] = useState<ConversationRow[]>([]);
  const [filter, setFilter] = useState<StatusFilter>("ALL");
  const [loading, setLoading] = useState(true);
  const abortRef = useRef<AbortController | null>(null);

  const refresh = useCallback((status: StatusFilter) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const query = status === "ALL" ? "" : `?status=${status}`;
    fetch(`/api/support/admin/conversations${query}`, { signal: controller.signal })
      .then((response) => (response.ok ? (response.json() as Promise<{ conversations: ConversationRow[] }>) : null))
      .then((data) => {
        if (!data || abortRef.current !== controller) return;
        setConversations(data.conversations);
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === "AbortError") return;
      })
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    refresh(filter);
    const interval = setInterval(() => refresh(filter), SUPPORT_POLL_INTERVAL_MS);
    return () => {
      clearInterval(interval);
      abortRef.current?.abort();
    };
  }, [filter, refresh]);

  return (
    <div>
      <div role="group" aria-label="Filter by status" className="mb-4 flex gap-1">
        {(["ALL", "OPEN", "CLOSED"] as const).map((option) => (
          <button
            key={option}
            type="button"
            onClick={() => setFilter(option)}
            aria-pressed={filter === option}
            className={cn(
              buttonVariants({ variant: filter === option ? "secondary" : "ghost", size: "sm" }),
            )}
          >
            {option === "ALL" ? "All" : option.charAt(0) + option.slice(1).toLowerCase()}
          </button>
        ))}
      </div>

      {loading ? (
        <p className="text-sm text-muted-foreground">Loading conversations…</p>
      ) : conversations.length === 0 ? (
        <div className="rounded-xl border bg-card p-10 text-center">
          <InboxIcon className="mx-auto size-10 text-muted-foreground" />
          <h3 className="mt-4 font-semibold">No conversations</h3>
          <p className="mt-1 text-sm text-muted-foreground">Customer support messages will appear here.</p>
        </div>
      ) : (
        <ul className="space-y-2">
          {conversations.map((conversation) => (
            <li key={conversation.id}>
              <Link
                href={`/admin/support/${conversation.id}`}
                className="flex items-center justify-between gap-4 rounded-xl border bg-card p-4 hover:bg-muted"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    {conversation.adminUnreadCount > 0 ? (
                      <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-primary" />
                    ) : null}
                    <span className="truncate font-medium">{conversation.customer.name ?? conversation.customer.email}</span>
                    <span className="shrink-0 rounded-full border px-2 py-0.5 text-xs text-muted-foreground">{conversation.status}</span>
                  </div>
                  <p className="mt-1 truncate text-sm text-muted-foreground">{conversation.lastMessagePreview ?? "No messages yet"}</p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1 text-xs text-muted-foreground">
                  <span>{formatSupportTime(conversation.lastMessageAt)}</span>
                  {conversation.adminUnreadCount > 0 ? (
                    <span className="rounded-full bg-destructive px-1.5 py-0.5 font-semibold leading-none text-destructive-foreground">
                      {conversation.adminUnreadCount > 9 ? "9+" : conversation.adminUnreadCount}
                    </span>
                  ) : null}
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
