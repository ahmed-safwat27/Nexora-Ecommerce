"use server";

import { revalidatePath } from "next/cache";

import { auth } from "@/auth";
import { isAdminRole } from "@/lib/auth-utils";
import { reportServerError } from "@/lib/observability";
import { prisma } from "@/lib/prisma";
import { buildAutoReplyMessage, buildMessagePreview, SUPPORT_AUTO_REPLY_HOURS } from "@/lib/support";
import { conversationIdSchema, supportMessageContentSchema } from "@/lib/validators";
import { consumeRateLimit, RATE_LIMITS } from "@/lib/rate-limit";

export type SupportActionState = { success?: boolean; message?: string };

/**
 * Re-checks the ADMIN role against the database on every call, matching
 * the rest of the admin action layer (admin.actions.ts, notification.actions.ts):
 * the session's role claim is never trusted on its own for authorization.
 */
async function adminUserId(): Promise<string | null> {
  const session = await auth();
  if (!session?.user?.id) return null;
  const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { role: true } });
  return isAdminRole(user?.role) ? session.user.id : null;
}

async function customerUserId(): Promise<string | null> {
  const session = await auth();
  return session?.user?.id ?? null;
}

/**
 * Customer sends a message. Creates the customer's one support conversation
 * on first use, or reopens it if it was CLOSED — "continuing a conversation"
 * always means this same thread. Message insert + conversation counter
 * update run in one transaction so the Admin unread count can never drift
 * from the messages that produced it.
 */
export async function sendCustomerMessageAction(formData: FormData): Promise<SupportActionState> {
  const customerId = await customerUserId();
  if (!customerId) return { success: false, message: "You must be signed in to contact support." };

  // Authenticated action, so keyed by user ID rather than IP. Bounds one
  // customer flooding their own conversation thread (and, downstream, the
  // Admin unread counters / inbox).
  const limit = consumeRateLimit(`support:message:${customerId}`, RATE_LIMITS.SUPPORT_MESSAGE_PER_USER);
  if (!limit.allowed) {
    return { success: false, message: "You're sending messages too quickly. Please wait a moment and try again." };
  }

  const parsed = supportMessageContentSchema.safeParse(formData.get("content"));
  if (!parsed.success) return { success: false, message: parsed.error.issues[0]?.message ?? "Invalid message." };
  const content = parsed.data;

  const customer = await prisma.user.findUnique({ where: { id: customerId }, select: { name: true, email: true } });
  const customerName = customer?.name?.trim() || customer?.email?.split("@")[0] || "there";

  try {
    await prisma.$transaction(async (tx) => {
      const conversation = await tx.supportConversation.upsert({
        where: { customerId },
        create: {
          customerId,
          status: "OPEN",
          lastMessageAt: new Date(),
          lastMessagePreview: buildMessagePreview({ content }),
          adminUnreadCount: 1,
        },
        update: {
          status: "OPEN",
          lastMessageAt: new Date(),
          lastMessagePreview: buildMessagePreview({ content }),
          adminUnreadCount: { increment: 1 },
        },
      });

      await tx.supportMessage.create({
        data: { conversationId: conversation.id, senderId: customerId, senderRole: "CUSTOMER", content },
      });

      const adminReplySender = await tx.user.findFirst({
        where: { role: "ADMIN" },
        select: { id: true },
      });

      if (!adminReplySender) return;

      const autoReplyMessage = buildAutoReplyMessage({
        customerName,
        conversationStatus: "OPEN",
        supportHours: SUPPORT_AUTO_REPLY_HOURS,
        locale: "en",
      });

      await tx.supportMessage.create({
        data: {
          conversationId: conversation.id,
          senderId: adminReplySender.id,
          senderRole: "ADMIN",
          content: autoReplyMessage,
        },
      });

      await tx.supportConversation.update({
        where: { id: conversation.id },
        data: {
          lastMessageAt: new Date(),
          lastMessagePreview: buildMessagePreview({ content: autoReplyMessage }),
          customerUnreadCount: { increment: 1 },
        },
      });
    });
  } catch (error) {
    reportServerError("support.customer_send_failed", { customerId }, error);
    return { success: false, message: "Could not send your message. Please try again." };
  }

  revalidatePath("/account/support");
  return { success: true };
}

/** Customer marks their conversation's Admin-authored messages read (does not touch adminUnreadCount). */
export async function markCustomerConversationReadAction(): Promise<void> {
  const customerId = await customerUserId();
  if (!customerId) return;

  const conversation = await prisma.supportConversation.findUnique({ where: { customerId }, select: { id: true } });
  if (!conversation) return;

  await prisma.$transaction([
    prisma.supportMessage.updateMany({
      where: { conversationId: conversation.id, senderRole: "ADMIN", readAt: null },
      data: { readAt: new Date() },
    }),
    prisma.supportConversation.update({ where: { id: conversation.id }, data: { customerUnreadCount: 0 } }),
  ]);
}

/**
 * Admin replies to a conversation. Any authorized Admin may reply to any
 * conversation (no per-conversation assignment), matching the existing
 * Admin Order Details access model. Silently no-ops for a missing
 * conversation ID, matching notification.actions.ts's ownership pattern.
 */
export async function sendAdminReplyAction(formData: FormData): Promise<SupportActionState> {
  const adminId = await adminUserId();
  if (!adminId) return { success: false, message: "Not authorized." };

  const conversationId = conversationIdSchema.safeParse(formData.get("conversationId"));
  if (!conversationId.success) return { success: false, message: "Invalid conversation." };

  const parsed = supportMessageContentSchema.safeParse(formData.get("content"));
  if (!parsed.success) return { success: false, message: parsed.error.issues[0]?.message ?? "Invalid message." };
  const content = parsed.data;

  try {
    const conversation = await prisma.supportConversation.findUnique({ where: { id: conversationId.data }, select: { id: true } });
    if (!conversation) return { success: false, message: "Conversation not found." };

    await prisma.$transaction([
      prisma.supportMessage.create({
        data: { conversationId: conversation.id, senderId: adminId, senderRole: "ADMIN", content },
      }),
      prisma.supportConversation.update({
        where: { id: conversation.id },
        // Replying to a CLOSED conversation reopens it — an explicit Admin
        // action, not silent continuation (see item 13 in the Phase 8 brief).
        data: { status: "OPEN", lastMessageAt: new Date(), lastMessagePreview: buildMessagePreview({ content }), customerUnreadCount: { increment: 1 } },
      }),
    ]);
  } catch (error) {
    reportServerError("support.admin_reply_failed", { adminId, conversationId: conversationId.data }, error);
    return { success: false, message: "Could not send the reply. Please try again." };
  }

  revalidatePath(`/admin/support/${conversationId.data}`);
  revalidatePath("/admin/support");
  return { success: true };
}

/** Admin marks one conversation's Customer-authored messages read (does not touch customerUnreadCount). */
export async function markAdminConversationReadAction(formData: FormData): Promise<void> {
  const adminId = await adminUserId();
  if (!adminId) return;

  const conversationId = conversationIdSchema.safeParse(formData.get("conversationId"));
  if (!conversationId.success) return;

  await prisma.$transaction([
    prisma.supportMessage.updateMany({
      where: { conversationId: conversationId.data, senderRole: "CUSTOMER", readAt: null },
      data: { readAt: new Date() },
    }),
    prisma.supportConversation.update({ where: { id: conversationId.data }, data: { adminUnreadCount: 0 } }),
  ]);

  revalidatePath("/admin/support");
}

/** Closes a conversation. A closed conversation stops accepting Admin-side replies from the UI until reopened. */
export async function closeConversationAction(formData: FormData): Promise<void> {
  const adminId = await adminUserId();
  if (!adminId) return;

  const conversationId = conversationIdSchema.safeParse(formData.get("conversationId"));
  if (!conversationId.success) return;

  await prisma.supportConversation.updateMany({ where: { id: conversationId.data }, data: { status: "CLOSED" } });
  revalidatePath(`/admin/support/${conversationId.data}`);
  revalidatePath("/admin/support");
}

/** Explicit Admin-side reopen. Customers also implicitly reopen by sending a new message (see sendCustomerMessageAction). */
export async function reopenConversationAction(formData: FormData): Promise<void> {
  const adminId = await adminUserId();
  if (!adminId) return;

  const conversationId = conversationIdSchema.safeParse(formData.get("conversationId"));
  if (!conversationId.success) return;

  await prisma.supportConversation.updateMany({ where: { id: conversationId.data }, data: { status: "OPEN" } });
  revalidatePath(`/admin/support/${conversationId.data}`);
  revalidatePath("/admin/support");
}
