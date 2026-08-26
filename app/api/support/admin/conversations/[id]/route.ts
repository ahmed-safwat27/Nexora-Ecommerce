import { auth } from "@/auth";
import { isAdminRole } from "@/lib/auth-utils";
import { prisma } from "@/lib/prisma";
import { SUPPORT_MESSAGE_PAGE_SIZE } from "@/lib/support";
import { conversationIdSchema } from "@/lib/validators";

export const runtime = "nodejs";

/**
 * Backs the Admin conversation detail panel's poll. Any authorized Admin
 * may read any conversation (see sendAdminReplyAction for the same access
 * model) — the ID comes from the route, but authorization is the database
 * role check below, not the ID's presence.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user?.id) return new Response("Unauthorized", { status: 401 });

  const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { role: true } });
  if (!isAdminRole(user?.role)) return new Response("Forbidden", { status: 403 });

  const id = conversationIdSchema.safeParse((await params).id);
  if (!id.success) return new Response("Invalid conversation ID", { status: 400 });

  const { searchParams } = new URL(request.url);
  const before = searchParams.get("before");
  const beforeDate = before ? new Date(before) : null;
  if (before && (!beforeDate || Number.isNaN(beforeDate.getTime()))) {
    return new Response("Invalid cursor", { status: 400 });
  }

  const conversation = await prisma.supportConversation.findUnique({
    where: { id: id.data },
    select: { id: true, status: true, adminUnreadCount: true, customer: { select: { name: true, email: true } } },
  });
  if (!conversation) return new Response("Not found", { status: 404 });

  const rows = await prisma.supportMessage.findMany({
    where: { conversationId: conversation.id, ...(beforeDate ? { createdAt: { lt: beforeDate } } : {}) },
    orderBy: { createdAt: "desc" },
    take: SUPPORT_MESSAGE_PAGE_SIZE + 1,
    select: { id: true, content: true, senderRole: true, createdAt: true, readAt: true },
  });

  const hasMore = rows.length > SUPPORT_MESSAGE_PAGE_SIZE;
  const messages = rows.slice(0, SUPPORT_MESSAGE_PAGE_SIZE).reverse();

  return Response.json({
    conversation: {
      id: conversation.id,
      status: conversation.status,
      unreadCount: conversation.adminUnreadCount,
      customer: conversation.customer,
    },
    messages,
    hasMore,
  });
}
