import { getCustomerRecipientId } from "@/lib/notifications/access";
import { countResponse, unauthenticated } from "@/lib/notifications/http";

export const runtime = "nodejs";

/** Unread count of the signed-in customer's notifications; what the navbar badge polls. */
export async function GET(request: Request) {
  const userId = await getCustomerRecipientId();
  if (!userId) return unauthenticated();
  return countResponse(request, { userId, audience: "CUSTOMER" });
}
