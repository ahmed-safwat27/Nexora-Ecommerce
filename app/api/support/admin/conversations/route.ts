import { auth } from "@/auth";
import { getAdminActorId } from "@/lib/admin/authz";
import { prisma } from "@/lib/prisma";
import { consumeRateLimit, RATE_LIMITS } from "@/lib/rate-limit";
import { NO_STORE } from "@/lib/support/http";
import { countAdminUnreadConversations } from "@/lib/support/queries";

export const runtime = "nodejs";

/**
 * Admin badge: conversations with customer messages no administrator has opened yet (capped count).
 *
 * Authorized on every request the same way as the admin actions: the ADMIN role is re-read from the database (getAdminActorId),
 * never taken from the session claim alone. 401 for anonymous visitors, 403 for signed-in non-admins (including demoted admins).
 * The inbox itself is rendered by the server page, so this endpoint exposes a number and nothing else.
 */
export async function GET() {
  const adminId = await getAdminActorId();
  if (!adminId) {
    // Distinguish 401 from 403 only for the status line; the body never says why.
    const session = await auth();
    return new Response(session?.user?.id ? "Forbidden" : "Unauthorized", { status: session?.user?.id ? 403 : 401, headers: NO_STORE });
  }

  if (!consumeRateLimit(`support:admin-read:${adminId}`, RATE_LIMITS.SUPPORT_READ_PER_USER).allowed) {
    return new Response("Too many requests", { status: 429, headers: NO_STORE });
  }

  const unreadConversations = await countAdminUnreadConversations(prisma);
  return Response.json({ unreadConversations }, { headers: NO_STORE });
}
