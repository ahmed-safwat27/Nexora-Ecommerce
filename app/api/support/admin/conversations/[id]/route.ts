import { getAdminActorId } from "@/lib/admin/authz";
import { prisma } from "@/lib/prisma";
import { consumeRateLimit, RATE_LIMITS } from "@/lib/rate-limit";
import { NO_STORE, parseMessageWindow } from "@/lib/support/http";
import { getAdminConversation, listAdminMessages } from "@/lib/support/queries";
import { parseConversationId } from "@/lib/support/validation";

export const runtime = "nodejs";

/**
 * Admin thread poll / history for one conversation (same ?afterSeq / ?beforeSeq contract as the customer route).
 * Any administrator may read any conversation (shared inbox, no assignment). The ADMIN role is re-read from the database on every
 * request; a customer (or a demoted administrator) gets 403 whatever id they ask for, so the route cannot be used to probe ids.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const adminId = await getAdminActorId();
  if (!adminId) return new Response("Forbidden", { status: 403, headers: NO_STORE });

  if (!consumeRateLimit(`support:admin-read:${adminId}`, RATE_LIMITS.SUPPORT_READ_PER_USER).allowed) {
    return new Response("Too many requests", { status: 429, headers: NO_STORE });
  }

  const window = parseMessageWindow(new URL(request.url).searchParams);
  if (!window.ok) return new Response("Invalid request", { status: 400, headers: NO_STORE });

  const conversationId = parseConversationId((await params).id);
  const conversation = conversationId ? await getAdminConversation(prisma, conversationId) : null;
  if (!conversationId || !conversation) return new Response("Not found", { status: 404, headers: NO_STORE });

  const { messages, hasEarlier } = await listAdminMessages(prisma, conversationId, window.window);
  return Response.json({ conversation, messages, hasEarlier }, { headers: NO_STORE });
}
