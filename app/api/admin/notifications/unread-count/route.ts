import { requireAdminRecipientId } from "@/lib/notifications/access";
import { auth } from "@/auth";
import { countResponse, forbidden, unauthenticated } from "@/lib/notifications/http";

export const runtime = "nodejs";

/** Unread count of the signed-in administrator's notifications; what the admin badge polls. Same authorization as the list. */
export async function GET(request: Request) {
  const adminId = await requireAdminRecipientId();
  if (!adminId) return (await auth())?.user?.id ? forbidden() : unauthenticated();
  return countResponse(request, { userId: adminId, audience: "ADMIN" });
}
