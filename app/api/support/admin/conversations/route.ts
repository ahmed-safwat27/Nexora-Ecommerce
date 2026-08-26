import { auth } from "@/auth";
import { isAdminRole } from "@/lib/auth-utils";
import { prisma } from "@/lib/prisma";
import { SUPPORT_CONVERSATION_PAGE_SIZE } from "@/lib/support";

export const runtime = "nodejs";

/**
 * Recent support conversations for the Admin list, backing its poll.
 *
 * Server-authorized on every request the same way as
 * app/api/admin/notifications/route.ts: the session is re-verified against
 * the database role, never the JWT claim alone. Customer identification is
 * limited to name/email (no address/phone), matching the "don't expose
 * unnecessary customer PII" requirement.
 */
export async function GET(request: Request) {
  const session = await auth();

  if (!session?.user?.id) {
    return new Response("Unauthorized", { status: 401 });
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { role: true },
  });

  if (!isAdminRole(user?.role)) {
    return new Response("Forbidden", { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const statusParam = searchParams.get("status");

  const where =
    statusParam === "OPEN" || statusParam === "CLOSED"
      ? { status: statusParam as "OPEN" | "CLOSED" }
      : {};

  const [conversations, totalUnread] = await Promise.all([
    prisma.supportConversation.findMany({
      where,
      orderBy: { lastMessageAt: "desc" },
      take: SUPPORT_CONVERSATION_PAGE_SIZE,
      select: {
        id: true,
        status: true,
        lastMessageAt: true,
        lastMessagePreview: true,
        adminUnreadCount: true,
        customer: {
          select: {
            name: true,
            email: true,
          },
        },
      },
    }),

    prisma.supportConversation.aggregate({
      _sum: {
        adminUnreadCount: true,
      },
    }),
  ]);

  return Response.json({
    conversations,
    totalUnread: totalUnread._sum.adminUnreadCount ?? 0,
  });
}