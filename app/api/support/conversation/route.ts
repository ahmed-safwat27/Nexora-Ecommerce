import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { consumeRateLimit, RATE_LIMITS } from "@/lib/rate-limit";
import { NO_STORE } from "@/lib/support/http";
import { countCustomerUnreadConversations } from "@/lib/support/queries";
import { isUuidString } from "@/lib/support/validation";

// Touches Postgres via Prisma, same requirement as app/api/search/route.ts.
export const runtime = "nodejs";

/**
 * Customer badge: how many of the signed-in customer's conversations have a support reply they have not opened yet (capped).
 * Always scoped to the session user; no id is accepted from the client. One indexed, capped count per call (the badge polls once a
 * minute and only while the tab is visible).
 */
export async function GET() {
  const session = await auth();
  const userId = session?.user?.id;
  if (!isUuidString(userId)) return new Response("Unauthorized", { status: 401, headers: NO_STORE });

  if (!consumeRateLimit(`support:read:${userId}`, RATE_LIMITS.SUPPORT_READ_PER_USER).allowed) {
    return new Response("Too many requests", { status: 429, headers: NO_STORE });
  }

  const unreadConversations = await countCustomerUnreadConversations(prisma, userId);
  return Response.json({ unreadConversations }, { headers: NO_STORE });
}
