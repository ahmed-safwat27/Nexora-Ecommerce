import { AI_LIMITS, ASSISTANT_DB, type Principal } from "./types";
import type { AiDb } from "./usage";

/**
 * Track B / AI-1: conversation storage services.
 *
 * Every function takes a server-derived `Principal` and puts BOTH `userId` and `assistant` in the `where` clause of
 * every read, write and delete. A conversation id is never sufficient on its own: an id belonging to another user, or
 * to the other assistant, or an expired one, behaves exactly like an id that does not exist (the same `null`/`false`
 * result, so there is no existence oracle). There is no function in this module that takes a user id as a plain string.
 *
 * Retention: `expiresAt = lastMessageAt + retentionDays`, extended by every turn. Reads ignore expired rows
 * immediately; `purgeExpiredAiData` (retention.ts) deletes them.
 */

const DAY_MS = 86_400_000;

export function expiryFrom(now: Date, retentionDays: number): Date {
  return new Date(now.getTime() + retentionDays * DAY_MS);
}

function ownerWhere(principal: Principal, now: Date) {
  return { userId: principal.userId, assistant: ASSISTANT_DB[principal.assistant], expiresAt: { gt: now } };
}

export type ConversationSummary = Readonly<{ id: string; title: string | null; messageCount: number; lastMessageAt: Date }>;
export type StoredMessage = Readonly<{ id: string; role: "USER" | "ASSISTANT"; content: string; createdAt: Date }>;

export async function findOwnedConversation(db: AiDb, principal: Principal, conversationId: string, now: Date): Promise<ConversationSummary | null> {
  return db.aiConversation.findFirst({
    where: { id: conversationId, ...ownerWhere(principal, now) },
    select: { id: true, title: true, messageCount: true, lastMessageAt: true },
  });
}

export async function listConversations(db: AiDb, principal: Principal, now: Date): Promise<ConversationSummary[]> {
  return db.aiConversation.findMany({
    where: ownerWhere(principal, now),
    orderBy: { lastMessageAt: "desc" },
    take: AI_LIMITS.listConversationsLimit,
    select: { id: true, title: true, messageCount: true, lastMessageAt: true },
  });
}

/** Messages of an owned conversation, oldest first. `null` when it is not the principal's (or expired or absent). */
export async function getConversationMessages(db: AiDb, principal: Principal, conversationId: string, now: Date): Promise<StoredMessage[] | null> {
  const conversation = await findOwnedConversation(db, principal, conversationId, now);
  if (!conversation) return null;
  return db.aiMessage.findMany({
    // The ownership check above and this filter use the same conversation id; messages are never read by id alone.
    where: { conversationId: conversation.id, conversation: ownerWhere(principal, now) },
    orderBy: { seq: "asc" },
    take: AI_LIMITS.maxMessagesPerConversation,
    select: { id: true, role: true, content: true, createdAt: true },
  });
}

/** The most recent messages (bounded by count and characters) used as model context, oldest first. */
export async function loadHistoryWindow(db: AiDb, principal: Principal, conversationId: string, now: Date): Promise<Array<{ role: "USER" | "ASSISTANT"; content: string }>> {
  const rows = await db.aiMessage.findMany({
    where: { conversationId, conversation: ownerWhere(principal, now) },
    orderBy: { seq: "desc" },
    take: AI_LIMITS.historyWindowMessages,
    select: { role: true, content: true },
  });
  const kept: Array<{ role: "USER" | "ASSISTANT"; content: string }> = [];
  let chars = 0;
  for (const row of rows) {
    if (chars + row.content.length > AI_LIMITS.historyWindowChars && kept.length > 0) break;
    chars += row.content.length;
    kept.push(row);
  }
  return kept.reverse();
}

export async function deleteConversation(db: AiDb, principal: Principal, conversationId: string): Promise<boolean> {
  // Deletion ignores expiry on purpose: an owner may remove an expired-but-not-yet-purged row. Messages cascade;
  // usage rows keep their metadata with `conversationId` set to NULL.
  const result = await db.aiConversation.deleteMany({
    where: { id: conversationId, userId: principal.userId, assistant: ASSISTANT_DB[principal.assistant] },
  });
  return result.count === 1;
}

export type PersistTurnResult =
  | { ok: true; conversationId: string; userMessageId: string; assistantMessageId: string; assistantCreatedAt: Date }
  | { ok: false; reason: "not_found" | "conversation_full" };

/**
 * Persist one completed turn (the user's message and the assistant's reply) atomically. Nothing is stored for a turn
 * that failed. Message sequence numbers come from an atomic increment of `messageCount`, so concurrent turns on the
 * same conversation never reuse a sequence number (and `@@unique([conversationId, seq])` backs this up).
 */
export async function persistTurn(
  db: AiDb,
  principal: Principal,
  args: { conversationId: string | null; userText: string; assistantText: string; title: string; now: Date; retentionDays: number },
): Promise<PersistTurnResult> {
  const { now } = args;
  const expiresAt = expiryFrom(now, args.retentionDays);
  const assistant = ASSISTANT_DB[principal.assistant];

  return db.$transaction(async (tx) => {
    let conversationId: string;
    let lastSeq: number;

    if (args.conversationId) {
      const updated = await tx.aiConversation.updateMany({
        where: {
          id: args.conversationId,
          ...ownerWhere(principal, now),
          messageCount: { lte: AI_LIMITS.maxMessagesPerConversation - 2 },
        },
        data: { messageCount: { increment: 2 }, lastMessageAt: now, expiresAt },
      });
      if (updated.count !== 1) {
        // Distinguish "full" from "not yours / gone" without revealing anything about other users' rows.
        const owned = await tx.aiConversation.findFirst({ where: { id: args.conversationId, ...ownerWhere(principal, now) }, select: { id: true } });
        return { ok: false, reason: owned ? "conversation_full" : "not_found" } as const;
      }
      const row = await tx.aiConversation.findFirstOrThrow({ where: { id: args.conversationId, userId: principal.userId, assistant }, select: { id: true, messageCount: true } });
      conversationId = row.id;
      lastSeq = row.messageCount;
    } else {
      const created = await tx.aiConversation.create({
        data: { assistant, userId: principal.userId, title: args.title, messageCount: 2, lastMessageAt: now, expiresAt, createdAt: now },
        select: { id: true },
      });
      conversationId = created.id;
      lastSeq = 2;
    }

    const userMessage = await tx.aiMessage.create({
      data: { conversationId, seq: lastSeq - 1, role: "USER", content: args.userText, createdAt: now },
      select: { id: true },
    });
    const assistantMessage = await tx.aiMessage.create({
      data: { conversationId, seq: lastSeq, role: "ASSISTANT", content: args.assistantText, createdAt: now },
      select: { id: true, createdAt: true },
    });

    return { ok: true, conversationId, userMessageId: userMessage.id, assistantMessageId: assistantMessage.id, assistantCreatedAt: assistantMessage.createdAt } as const;
  });
}
