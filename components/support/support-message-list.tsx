"use client";

import { formatSupportTime } from "@/lib/support";
import { Button } from "@/components/ui/button";

export type SupportMessageItem = {
  id: string;
  content: string;
  senderRole: "CUSTOMER" | "ADMIN";
  createdAt: string;
  readAt: string | null;
};

/**
 * Renders one side's message thread. `ownRole` decides bubble alignment —
 * the customer panel passes "CUSTOMER", the Admin panel passes "ADMIN" —
 * so the same component reads correctly from either side without knowing
 * which app it's running in.
 */
export function SupportMessageList({
  messages,
  ownRole,
  otherPartyLabel,
  hasMore,
  loadingMore,
  onLoadMore,
}: {
  messages: SupportMessageItem[];
  ownRole: "CUSTOMER" | "ADMIN";
  otherPartyLabel: string;
  hasMore: boolean;
  loadingMore: boolean;
  onLoadMore: () => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      {hasMore ? (
        <div className="flex justify-center">
          <Button type="button" variant="outline" size="sm" onClick={onLoadMore} disabled={loadingMore}>
            {loadingMore ? "Loading…" : "Load earlier messages"}
          </Button>
        </div>
      ) : null}

      <ol role="log" aria-live="polite" aria-relevant="additions" className="flex flex-col gap-3">
        {messages.map((message) => {
          const isOwn = message.senderRole === ownRole;
          return (
            <li key={message.id} className={`flex flex-col ${isOwn ? "items-end" : "items-start"}`}>
              <div
                className={`max-w-[85%] rounded-xl px-3.5 py-2.5 text-sm leading-relaxed break-words whitespace-pre-wrap sm:max-w-[70%] ${
                  isOwn ? "bg-primary text-primary-foreground" : "bg-muted text-foreground"
                }`}
              >
                {message.content}
              </div>
              <span className="mt-1 px-1 text-xs text-muted-foreground">
                {isOwn ? "You" : otherPartyLabel} · <time dateTime={message.createdAt}>{formatSupportTime(message.createdAt)}</time>
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
