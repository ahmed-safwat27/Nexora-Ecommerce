"use server";

import { revalidatePath } from "next/cache";

import { auth } from "@/auth";
import { getAdminActorId } from "@/lib/admin/authz";
import { prisma } from "@/lib/prisma";
import { consumeRateLimit, RATE_LIMITS } from "@/lib/rate-limit";
import { supportFail, type SupportResult } from "@/lib/support/model";
import {
  changeConversationStatus, createCustomerConversation, markAdminRead, markCustomerRead, sendAdminReply, sendCustomerMessage,
  type CreateResult, type MessageResult, type StatusResult,
} from "@/lib/support/service";
import {
  isUuidString, parseConversationId, parseCreateConversationInput, parseReplyInput, parseStatusInput,
} from "@/lib/support/validation";

/**
 * Support Server Actions (Phase 8).
 *
 * Server Actions are public POST endpoints, so each one authorizes ITSELF: the customer actions take the user id from the session
 * (never from the client), and the admin actions re-read the ADMIN role from the database (`getAdminActorId`) on every call and the
 * service re-checks it inside the write transaction. Input is `unknown` and parsed here; the client can only say WHAT it wants, never
 * WHO it is. Results are stable error CODES (see SupportErrorCode), not English sentences: the UI localizes them.
 *
 * There is deliberately no auto-reply here. Every ADMIN-authored message in a conversation was written by a signed-in administrator.
 */

type Input = Record<string, unknown>;
const asRecord = (raw: unknown): Input => (raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Input) : {});

async function customerId(): Promise<string | null> {
  const session = await auth();
  const id = session?.user?.id;
  return isUuidString(id) ? id : null;
}

/** Rate limit keyed by the authenticated user id; a refusal is a normal result, never a thrown error. */
const limited = (scope: string, userId: string, config: Parameters<typeof consumeRateLimit>[1]): boolean =>
  !consumeRateLimit(`support:${scope}:${userId}`, config).allowed;

const customerPaths = (conversationId?: string) => {
  revalidatePath("/account/support");
  if (conversationId) revalidatePath(`/account/support/${conversationId}`);
};
const adminPaths = (conversationId?: string) => {
  revalidatePath("/admin/support");
  if (conversationId) revalidatePath(`/admin/support/${conversationId}`);
};

// ---- Customer ---------------------------------------------------------------------------------------------------------------

/** Opens a new conversation: subject, category, optional own order, first message. Idempotent per `idempotencyKey`. */
export async function createSupportConversationAction(raw: unknown): Promise<SupportResult<CreateResult>> {
  const userId = await customerId();
  if (!userId) return supportFail("FORBIDDEN");
  if (limited("create", userId, RATE_LIMITS.SUPPORT_CREATE_PER_USER)) return supportFail("RATE_LIMITED");

  const parsed = parseCreateConversationInput(asRecord(raw));
  if (!parsed.ok) return supportFail("VALIDATION", { fieldErrors: parsed.fieldErrors });

  const result = await createCustomerConversation(prisma, userId, parsed.data);
  if (result.ok) {
    customerPaths();
    adminPaths();
  }
  return result;
}

/** A customer reply in one of their own conversations. May reopen a RESOLVED one; never a CLOSED one. */
export async function sendCustomerSupportMessageAction(raw: unknown): Promise<SupportResult<MessageResult>> {
  const userId = await customerId();
  if (!userId) return supportFail("FORBIDDEN");
  if (limited("message", userId, RATE_LIMITS.SUPPORT_MESSAGE_PER_USER)) return supportFail("RATE_LIMITED");

  const parsed = parseReplyInput(asRecord(raw));
  if (!parsed.ok) return supportFail("VALIDATION", { fieldErrors: parsed.fieldErrors });

  const result = await sendCustomerMessage(prisma, userId, parsed.data);
  if (result.ok) {
    customerPaths(parsed.data.conversationId);
    adminPaths(parsed.data.conversationId);
  }
  return result;
}

/** Moves the customer's read cursor of one of their own conversations. Not audited, not notified. */
export async function markCustomerSupportReadAction(raw: unknown): Promise<SupportResult<{ changed: boolean }>> {
  const userId = await customerId();
  if (!userId) return supportFail("FORBIDDEN");
  if (limited("read", userId, RATE_LIMITS.SUPPORT_READ_PER_USER)) return supportFail("RATE_LIMITED");

  const input = asRecord(raw);
  const conversationId = parseConversationId(input.conversationId);
  if (!conversationId) return supportFail("NOT_FOUND");
  const upToSeq = typeof input.upToSeq === "number" && Number.isFinite(input.upToSeq) ? input.upToSeq : undefined;

  try {
    const { changed } = await markCustomerRead(prisma, userId, conversationId, upToSeq);
    if (changed) customerPaths(conversationId);
    return { ok: true, data: { changed } };
  } catch {
    return supportFail("UNAVAILABLE");
  }
}

// ---- Administrator ----------------------------------------------------------------------------------------------------------

/** An administrator reply. Allowed while the conversation is OPEN or WAITING_FOR_CUSTOMER; RESOLVED/CLOSED must be reopened first. */
export async function sendAdminSupportReplyAction(raw: unknown): Promise<SupportResult<MessageResult>> {
  const adminId = await getAdminActorId();
  if (!adminId) return supportFail("FORBIDDEN");
  if (limited("admin-message", adminId, RATE_LIMITS.SUPPORT_ADMIN_MESSAGE_PER_USER)) return supportFail("RATE_LIMITED");

  const parsed = parseReplyInput(asRecord(raw));
  if (!parsed.ok) return supportFail("VALIDATION", { fieldErrors: parsed.fieldErrors });

  const result = await sendAdminReply(prisma, adminId, parsed.data);
  if (result.ok) {
    adminPaths(parsed.data.conversationId);
    customerPaths(parsed.data.conversationId);
  }
  return result;
}

/** An explicit, audited status change (resolve, close, reopen). A no-op change writes nothing and notifies nobody. */
export async function changeSupportStatusAction(raw: unknown): Promise<SupportResult<StatusResult>> {
  const adminId = await getAdminActorId();
  if (!adminId) return supportFail("FORBIDDEN");
  if (limited("status", adminId, RATE_LIMITS.SUPPORT_STATUS_PER_USER)) return supportFail("RATE_LIMITED");

  const parsed = parseStatusInput(asRecord(raw));
  if (!parsed.ok) return supportFail("VALIDATION", { fieldErrors: parsed.fieldErrors });

  const result = await changeConversationStatus(prisma, adminId, parsed.data.conversationId, parsed.data.to);
  if (result.ok && result.data.changed) {
    adminPaths(parsed.data.conversationId);
    customerPaths(parsed.data.conversationId);
  }
  return result;
}

/** Moves the shared administrator read cursor. Not audited, not notified. */
export async function markAdminSupportReadAction(raw: unknown): Promise<SupportResult<{ changed: boolean }>> {
  const adminId = await getAdminActorId();
  if (!adminId) return supportFail("FORBIDDEN");
  if (limited("admin-read", adminId, RATE_LIMITS.SUPPORT_READ_PER_USER)) return supportFail("RATE_LIMITED");

  const input = asRecord(raw);
  const conversationId = parseConversationId(input.conversationId);
  if (!conversationId) return supportFail("NOT_FOUND");
  const upToSeq = typeof input.upToSeq === "number" && Number.isFinite(input.upToSeq) ? input.upToSeq : undefined;

  const result = await markAdminRead(prisma, adminId, conversationId, upToSeq);
  if (result.ok && result.data.changed) adminPaths(conversationId);
  return result;
}
