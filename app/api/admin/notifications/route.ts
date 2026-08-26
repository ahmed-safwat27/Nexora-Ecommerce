import { auth } from "@/auth";
import { isAdminRole } from "@/lib/auth-utils";
import { NOTIFICATION_RECENT_LIMIT } from "@/lib/notifications";
import { prisma } from "@/lib/prisma";

// Touches Postgres via Prisma, same requirement as the rest of the app's
// data access (see app/api/search/route.ts).
export const runtime = "nodejs";

/**
 * Recent notifications + unread count for the signed-in Admin, backing the
 * header bell's ~30s poll.
 *
 * Server-authorized on every request: the session is re-verified against
 * the database role (never the JWT claim alone), and every query is scoped
 * to `userId: session.user.id` so one Admin can never see another Admin's
 * notifications — there is no notification ID or Admin ID accepted from
 * the client that could be used to fetch someone else's data.
 */
export async function GET() {
  const session = await auth();
  if (!session?.user?.id) return new Response("Unauthorized", { status: 401 });

  const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { role: true } });
  if (!isAdminRole(user?.role)) return new Response("Forbidden", { status: 403 });

  const userId = session.user.id;
  const [notifications, unreadCount] = await Promise.all([
    prisma.notification.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: NOTIFICATION_RECENT_LIMIT,
      select: { id: true, type: true, title: true, message: true, orderId: true, isRead: true, createdAt: true },
    }),
    prisma.notification.count({ where: { userId, isRead: false } }),
  ]);

  return Response.json({ notifications, unreadCount });
}
