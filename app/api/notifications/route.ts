import { getCustomerRecipientId } from "@/lib/notifications/access";
import { listResponse, unauthenticated } from "@/lib/notifications/http";

export const runtime = "nodejs";

/**
 * The signed-in customer's own notifications (Phase 7), newest first, keyset-paginated.
 * The owner is the Auth.js session user; the request cannot name another one (unknown parameters are rejected, and the
 * audience is fixed to CUSTOMER here, so administrator notifications are unreachable from this route).
 */
export async function GET(request: Request) {
  const userId = await getCustomerRecipientId();
  if (!userId) return unauthenticated();
  return listResponse(request, { userId, audience: "CUSTOMER" });
}
