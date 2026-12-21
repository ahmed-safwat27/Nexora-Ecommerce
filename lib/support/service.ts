import "server-only";

import { AdminAuthorizationError, assertAdminInTransaction } from "@/lib/admin/authz";
import { recordAdminAuditEvent } from "@/lib/admin/audit";
import { Prisma, type PrismaClient } from "@/lib/generated/prisma/client";
import { notifySupportMessageReceived, notifySupportReply, notifySupportStatusChanged } from "@/lib/notifications/events";
import { buildMessagePreview } from "@/lib/support";
import {
  supportFail, supportOk, type SupportCategory, type SupportResult, type SupportStatus,
} from "./model";
import { payloadHash } from "./payload";
import { canAdminChangeStatus, isNotifiedStatusTarget, nextStatusOnMessage } from "./state-machine";
import type { CreateConversationInput, ReplyInput } from "./validation";

/**
 * Support domain service (Phase 8). The ONLY writer of SupportConversation / SupportMessage.
 *
 * Guarantees, all enforced here (never by the UI):
 *  - Authorship is server-derived: callers pass the authenticated customer id or the verified administrator id, never a role
 *    or sender taken from a request. Customer functions can only ever touch conversations of `customerId`; a conversation that
 *    belongs to someone else is indistinguishable from one that does not exist (NOT_FOUND).
 *  - Every write is one PostgreSQL transaction on a ROW-LOCKED conversation (`SELECT ... FOR UPDATE`), so messages get a gapless
 *    `seq`, the status machine sees a stable status, and concurrent sends serialize instead of racing.
 *  - A message, the conversation update, the audit event (administrator actions) and the notification rows commit TOGETHER.
 *    If any of them fails the whole operation rolls back and the caller gets a retryable UNAVAILABLE: nothing was stored, and
 *    repeating the same submission (same operation identity) is safe. There is no outbox and no background promise.
 *  - Idempotency: every message carries an operation identity (UUID) scoped to its author, plus a hash of what was submitted.
 *    Same identity + same hash = the original result is returned (`replayed: true`, no second message, no second notification);
 *    same identity + different hash = IDEMPOTENCY_CONFLICT, nothing stored.
 *  - Messages are append-only (also enforced by a database trigger). Nothing here edits or deletes one.
 *  - Audit metadata and notification parameters contain ids and enum codes only: never message text, subject or personal data.
 *  - Nothing here reads or writes AI tables, and nothing calls a model.
 */

export type SupportDb = Pick<PrismaClient, "$transaction">;

type Tx = Prisma.TransactionClient;

const TX_OPTIONS = { timeout: 15_000, maxWait: 10_000 } as const;

type Locked = {
  id: string; customerId: string; status: SupportStatus; category: SupportCategory; messageSeq: number; lastMessageAt: Date;
};

/** Locks one conversation row. With `customerId` the lookup is also an ownership check, in the same statement. */
async function lockConversation(tx: Tx, id: string, customerId?: string): Promise<Locked | null> {
  const rows = customerId
    ? await tx.$queryRaw<Locked[]>`SELECT "id", "customerId", "status"::text AS "status", "category"::text AS "category", "messageSeq", "lastMessageAt" FROM "SupportConversation" WHERE "id" = ${id}::uuid AND "customerId" = ${customerId}::uuid FOR UPDATE`
    : await tx.$queryRaw<Locked[]>`SELECT "id", "customerId", "status"::text AS "status", "category"::text AS "category", "messageSeq", "lastMessageAt" FROM "SupportConversation" WHERE "id" = ${id}::uuid FOR UPDATE`;
  return rows[0] ?? null;
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

/** Never leaks exception text to the caller and never logs message content: only the error class and Prisma code. */
function unexpected(error: unknown): SupportResult<never> {
  if (error instanceof AdminAuthorizationError) return supportFail("FORBIDDEN");
  const code = error instanceof Prisma.PrismaClientKnownRequestError ? error.code : undefined;
  console.error("support.operation_failed", { error: error instanceof Error ? error.name : "unknown", code });
  return supportFail("UNAVAILABLE");
}

/**
 * Runs one transactional operation. A unique violation on the operation identity means a concurrent request with the same key
 * committed first; the transaction was rolled back (leaving nothing behind), so running the operation once more finds that
 * message and returns it as a replay (or reports a conflict). Anything else becomes a safe, retryable UNAVAILABLE.
 */
async function run<T>(operation: () => Promise<SupportResult<T>>): Promise<SupportResult<T>> {
  try {
    return await operation();
  } catch (first) {
    if (!isUniqueViolation(first)) return unexpected(first);
    try {
      return await operation();
    } catch (second) {
      return unexpected(second);
    }
  }
}

// ---- Customer: create a conversation --------------------------------------------------------------------------------------
export type CreateResult = { conversationId: string; messageId: string; replayed: boolean };

/**
 * Creates a conversation AND its first message atomically (never an empty conversation), then notifies administrators.
 * The related order, if any, is resolved here through the customer's own orders; a client-supplied id never grants access.
 */
export async function createCustomerConversation(db: SupportDb, customerId: string, input: CreateConversationInput): Promise<SupportResult<CreateResult>> {
  const hash = payloadHash({ op: "create", subject: input.subject, category: input.category, relatedOrderId: input.relatedOrderId, content: input.content });
  return run(() => db.$transaction(async (tx): Promise<SupportResult<CreateResult>> => {
    // Serializes concurrent submissions of the SAME operation identity, so only one creates a conversation.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`support:create:${customerId}:${input.idempotencyKey}`}, 0))`;

    const existing = await tx.supportMessage.findUnique({
      where: { senderId_idempotencyKey: { senderId: customerId, idempotencyKey: input.idempotencyKey } },
      select: { id: true, conversationId: true, payloadHash: true },
    });
    if (existing) {
      return existing.payloadHash === hash
        ? supportOk({ conversationId: existing.conversationId, messageId: existing.id, replayed: true })
        : supportFail("IDEMPOTENCY_CONFLICT");
    }

    if (input.relatedOrderId) {
      const order = await tx.order.findFirst({ where: { id: input.relatedOrderId, userId: customerId }, select: { id: true } });
      if (!order) return supportFail("ORDER_NOT_FOUND");
    }

    const now = new Date();
    const conversation = await tx.supportConversation.create({
      data: {
        customerId, subject: input.subject, category: input.category, relatedOrderId: input.relatedOrderId, status: "OPEN",
        lastMessageAt: now, lastMessagePreview: buildMessagePreview({ content: input.content }),
        messageSeq: 1, lastCustomerSeq: 1,
      },
      select: { id: true },
    });
    const message = await tx.supportMessage.create({
      data: {
        conversationId: conversation.id, senderId: customerId, senderRole: "CUSTOMER", content: input.content, createdAt: now,
        seq: 1, idempotencyKey: input.idempotencyKey, payloadHash: hash,
      },
      select: { id: true },
    });
    await notifySupportMessageReceived(tx, { id: conversation.id, category: input.category }, message.id, true);
    return supportOk({ conversationId: conversation.id, messageId: message.id, replayed: false });
  }, TX_OPTIONS));
}

// ---- Shared: append one message ------------------------------------------------------------------------------------------
export type MessageResult = { messageId: string; seq: number; status: SupportStatus; replayed: boolean; reopened: boolean };

type AppendArgs = {
  tx: Tx; locked: Locked; senderId: string; role: "CUSTOMER" | "ADMIN"; input: ReplyInput; hash: string; nextStatus: SupportStatus;
};

async function appendMessage({ tx, locked, senderId, role, input, hash, nextStatus }: AppendArgs): Promise<{ id: string; seq: number }> {
  const now = new Date();
  const seq = locked.messageSeq + 1;
  const message = await tx.supportMessage.create({
    data: { conversationId: locked.id, senderId, senderRole: role, content: input.content, createdAt: now, seq, idempotencyKey: input.idempotencyKey, payloadHash: hash },
    select: { id: true },
  });
  await tx.supportConversation.update({
    where: { id: locked.id },
    data: {
      status: nextStatus,
      messageSeq: seq,
      ...(role === "CUSTOMER" ? { lastCustomerSeq: seq } : { lastAdminSeq: seq }),
      // Under the row lock `now` is taken after every earlier message committed, and GREATEST-by-hand keeps the activity time
      // monotonic even if two application clocks disagree by a few milliseconds.
      lastMessageAt: now > locked.lastMessageAt ? now : locked.lastMessageAt,
      lastMessagePreview: buildMessagePreview({ content: input.content }),
    },
  });
  return { id: message.id, seq };
}

// ---- Customer: reply ----------------------------------------------------------------------------------------------------
/** A customer message in their OWN conversation. May reopen a RESOLVED conversation; a CLOSED one is rejected. */
export async function sendCustomerMessage(db: SupportDb, customerId: string, input: ReplyInput): Promise<SupportResult<MessageResult>> {
  const hash = payloadHash({ op: "reply", conversationId: input.conversationId, content: input.content });
  return run(() => db.$transaction(async (tx): Promise<SupportResult<MessageResult>> => {
    const locked = await lockConversation(tx, input.conversationId, customerId);
    if (!locked) return supportFail("NOT_FOUND");

    // Replay check AFTER the lock: a concurrent twin has committed by now, and a retry of a message that was accepted before the
    // conversation was closed still gets its original answer.
    const existing = await tx.supportMessage.findUnique({
      where: { senderId_idempotencyKey: { senderId: customerId, idempotencyKey: input.idempotencyKey } },
      select: { id: true, seq: true, payloadHash: true },
    });
    if (existing) {
      return existing.payloadHash === hash
        ? supportOk({ messageId: existing.id, seq: existing.seq, status: locked.status, replayed: true, reopened: false })
        : supportFail("IDEMPOTENCY_CONFLICT");
    }

    const next = nextStatusOnMessage("CUSTOMER", locked.status);
    if (!next) return supportFail("CONVERSATION_CLOSED");

    const message = await appendMessage({ tx, locked, senderId: customerId, role: "CUSTOMER", input, hash, nextStatus: next });
    await notifySupportMessageReceived(tx, { id: locked.id, category: locked.category }, message.id, false);
    return supportOk({ messageId: message.id, seq: message.seq, status: next, replayed: false, reopened: locked.status === "RESOLVED" });
  }, TX_OPTIONS));
}

// ---- Administrator: reply -----------------------------------------------------------------------------------------------
/**
 * An administrator reply. `adminId` MUST be the id returned by getAdminActorId(); the role is re-verified inside the
 * transaction. A RESOLVED or CLOSED conversation must be reopened first (an explicit, audited status change).
 */
export async function sendAdminReply(db: SupportDb, adminId: string, input: ReplyInput): Promise<SupportResult<MessageResult>> {
  const hash = payloadHash({ op: "reply", conversationId: input.conversationId, content: input.content });
  return run(() => db.$transaction(async (tx): Promise<SupportResult<MessageResult>> => {
    await assertAdminInTransaction(tx, adminId);
    const locked = await lockConversation(tx, input.conversationId);
    if (!locked) return supportFail("NOT_FOUND");

    const existing = await tx.supportMessage.findUnique({
      where: { senderId_idempotencyKey: { senderId: adminId, idempotencyKey: input.idempotencyKey } },
      select: { id: true, seq: true, payloadHash: true },
    });
    if (existing) {
      return existing.payloadHash === hash
        ? supportOk({ messageId: existing.id, seq: existing.seq, status: locked.status, replayed: true, reopened: false })
        : supportFail("IDEMPOTENCY_CONFLICT");
    }

    const next = nextStatusOnMessage("ADMIN", locked.status);
    if (!next) return supportFail("CONVERSATION_CLOSED");

    const message = await appendMessage({ tx, locked, senderId: adminId, role: "ADMIN", input, hash, nextStatus: next });
    await recordAdminAuditEvent(tx, {
      actorId: adminId, action: "support.admin_replied", resourceType: "SupportConversation", resourceId: locked.id,
      metadata: { messageId: message.id, seq: message.seq, fromStatus: locked.status, toStatus: next },
    });
    await notifySupportReply(tx, { id: locked.id, customerId: locked.customerId }, message.id);
    return supportOk({ messageId: message.id, seq: message.seq, status: next, replayed: false, reopened: false });
  }, TX_OPTIONS));
}

// ---- Administrator: status ----------------------------------------------------------------------------------------------
export type StatusResult = { from: SupportStatus; to: SupportStatus; changed: boolean };

/**
 * An explicit administrator status change, validated against the state machine on the locked row. Choosing the current status
 * is a successful no-op (no audit event, no notification), which makes double clicks and retries harmless. A change to
 * RESOLVED, CLOSED or (re)OPEN is audited and announced to the customer; reading never notifies.
 */
export async function changeConversationStatus(db: SupportDb, adminId: string, conversationId: string, to: SupportStatus): Promise<SupportResult<StatusResult>> {
  return run(() => db.$transaction(async (tx): Promise<SupportResult<StatusResult>> => {
    await assertAdminInTransaction(tx, adminId);
    const locked = await lockConversation(tx, conversationId);
    if (!locked) return supportFail("NOT_FOUND");
    if (locked.status === to) return supportOk({ from: locked.status, to, changed: false });
    if (!canAdminChangeStatus(locked.status, to)) return supportFail("INVALID_TRANSITION");

    await tx.supportConversation.update({ where: { id: locked.id }, data: { status: to } });
    const auditEventId = await recordAdminAuditEvent(tx, {
      actorId: adminId, action: "support.status_changed", resourceType: "SupportConversation", resourceId: locked.id,
      metadata: { fromStatus: locked.status, toStatus: to },
    });
    if (isNotifiedStatusTarget(to)) {
      await notifySupportStatusChanged(tx, { id: locked.id, customerId: locked.customerId }, auditEventId, to);
    }
    return supportOk({ from: locked.status, to, changed: true });
  }, TX_OPTIONS));
}

// ---- Read state ----------------------------------------------------------------------------------------------------------
/**
 * Advances the customer's read cursor of ONE of their conversations to `upToSeq` (default: everything). The cursor only moves
 * forward and never past the last message. One conditional UPDATE: no per-message writes, no notification, no audit event.
 * Another customer's (or a missing) conversation changes nothing and looks the same as "already read".
 */
export async function markCustomerRead(db: Pick<PrismaClient, "$executeRaw">, customerId: string, conversationId: string, upToSeq = 2_147_483_647): Promise<{ changed: boolean }> {
  const target = Math.max(0, Math.min(Math.trunc(upToSeq), 2_147_483_647));
  const changed = await db.$executeRaw`
    UPDATE "SupportConversation"
    SET "customerReadSeq" = LEAST("messageSeq", ${target}::int), "customerLastReadAt" = clock_timestamp()
    WHERE "id" = ${conversationId}::uuid AND "customerId" = ${customerId}::uuid AND "customerReadSeq" < LEAST("messageSeq", ${target}::int)`;
  return { changed: changed > 0 };
}

/** Same for administrators. The cursor is shared by all administrators (single ADMIN role, no assignment). */
export async function markAdminRead(db: SupportDb, adminId: string, conversationId: string, upToSeq = 2_147_483_647): Promise<SupportResult<{ changed: boolean }>> {
  const target = Math.max(0, Math.min(Math.trunc(upToSeq), 2_147_483_647));
  try {
    return await db.$transaction(async (tx) => {
      await assertAdminInTransaction(tx, adminId);
      const changed = await tx.$executeRaw`
        UPDATE "SupportConversation"
        SET "adminReadSeq" = LEAST("messageSeq", ${target}::int), "adminLastReadAt" = clock_timestamp()
        WHERE "id" = ${conversationId}::uuid AND "adminReadSeq" < LEAST("messageSeq", ${target}::int)`;
      return supportOk({ changed: changed > 0 });
    }, TX_OPTIONS);
  } catch (error) {
    return unexpected(error);
  }
}
