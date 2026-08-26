import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { SUPPORT_MESSAGE_PAGE_SIZE } from "@/lib/support";

// Touches Postgres via Prisma, same requirement as app/api/search/route.ts
// and app/api/admin/notifications/route.ts.
export const runtime = "nodejs";

/**
 * Backs the customer support panel's poll (see
 * components/support/customer-support-panel.tsx). Always scoped to the
 * signed-in customer's own conversation via `customerId: session.user.id`
 * — there is no conversation ID accepted from the client, so this endpoint
 * can never be used to read another customer's messages (IDOR-safe by
 * construction, not by an ownership check that could be forgotten).
 *
 * `before` (a message `createdAt` ISO string) pages further into history;
 * omitted on the initial load, which returns the most recent page.
 */
export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user?.id) return new Response("Unauthorized", { status: 401 });

  const { searchParams } = new URL(request.url);
  const before = searchParams.get("before");
  const beforeDate = before ? new Date(before) : null;
  if (before && (!beforeDate || Number.isNaN(beforeDate.getTime()))) {
    return new Response("Invalid cursor", { status: 400 });
  }

  const conversation = await prisma.supportConversation.findUnique({
    where: { customerId: session.user.id },
    select: { id: true, status: true, customerUnreadCount: true },
  });

  if (!conversation) {
    return Response.json({ conversation: null, messages: [], hasMore: false });
  }

  const rows = await prisma.supportMessage.findMany({
    where: { conversationId: conversation.id, ...(beforeDate ? { createdAt: { lt: beforeDate } } : {}) },
    orderBy: { createdAt: "desc" },
    take: SUPPORT_MESSAGE_PAGE_SIZE + 1,
    select: { id: true, content: true, senderRole: true, createdAt: true, readAt: true },
  });

  const hasMore = rows.length > SUPPORT_MESSAGE_PAGE_SIZE;
  const messages = rows.slice(0, SUPPORT_MESSAGE_PAGE_SIZE).reverse();

  return Response.json({
    conversation: { id: conversation.id, status: conversation.status, unreadCount: conversation.customerUnreadCount },
    messages,
    hasMore,
  });
}
