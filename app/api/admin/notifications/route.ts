import { requireAdminRecipientId } from "@/lib/notifications/access";
import { auth } from "@/auth";
import { forbidden, listResponse, unauthenticated } from "@/lib/notifications/http";

// Touches Postgres via Prisma, same requirement as the rest of the app's data access (see app/api/search/route.ts).
export const runtime = "nodejs";

/**
 * The signed-in administrator's notifications (Phase 7), newest first, keyset-paginated.
 *
 * Authorized on every request by `requireAdminRecipientId`, which re-reads the role from the DATABASE (the session role claim
 * is never trusted). A customer, an anonymous visitor and a demoted administrator get 401/403 before any notification query
 * runs. The audience is fixed to ADMIN here; the recipient is the verified administrator, never a client-supplied id.
 */
export async function GET(request: Request) {
  const adminId = await requireAdminRecipientId();
  if (!adminId) return (await auth())?.user?.id ? forbidden() : unauthenticated();
  return listResponse(request, { userId: adminId, audience: "ADMIN" });
}
