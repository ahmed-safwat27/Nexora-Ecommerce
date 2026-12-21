import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { consumeRateLimit, RATE_LIMITS } from "@/lib/rate-limit";
import { NO_STORE, parseMessageWindow } from "@/lib/support/http";
import { getCustomerConversation, listCustomerMessages } from "@/lib/support/queries";
import { isUuidString, parseConversationId } from "@/lib/support/validation";

export const runtime = "nodejs";

/**
 * Live updates and history for ONE of the signed-in customer's conversations.
 *  ?afterSeq=N   messages newer than N (the thread poll, every 15 s while the tab is visible)
 *  ?beforeSeq=N  the page of earlier messages before N ("load earlier")
 * Ownership is part of every query (customerId from the SESSION), so another customer's id, a malformed id and a missing id all get
 * the same 404: the response never says whether a conversation exists.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  const userId = session?.user?.id;
  if (!isUuidString(userId)) return new Response("Unauthorized", { status: 401, headers: NO_STORE });

  if (!consumeRateLimit(`support:read:${userId}`, RATE_LIMITS.SUPPORT_READ_PER_USER).allowed) {
    return new Response("Too many requests", { status: 429, headers: NO_STORE });
  }

  const window = parseMessageWindow(new URL(request.url).searchParams);
  if (!window.ok) return new Response("Invalid request", { status: 400, headers: NO_STORE });

  const conversationId = parseConversationId((await params).id);
  const conversation = conversationId ? await getCustomerConversation(prisma, userId, conversationId) : null;
  if (!conversationId || !conversation) return new Response("Not found", { status: 404, headers: NO_STORE });

  const { messages, hasEarlier } = await listCustomerMessages(prisma, userId, conversationId, window.window);
  return Response.json({ conversation, messages, hasEarlier }, { headers: NO_STORE });
}
