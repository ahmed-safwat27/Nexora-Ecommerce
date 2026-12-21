import "server-only";

import { auth } from "@/auth";
import { getAdminActorId } from "@/lib/admin/authz";
import { isUuid } from "./definitions";

/**
 * Who is asking, decided on the server for every request (Phase 7).
 *
 * The notification owner is ALWAYS taken from here. No endpoint, Server Action or component accepts a recipient id from the
 * client, and the two audiences have separate entry points so a customer session can never reach an administrator inbox:
 *
 *   getCustomerRecipientId()   the Auth.js session user (a customer inbox is owned by whoever is signed in);
 *   requireAdminRecipientId()  the same, but only if the DATABASE says that user is an administrator right now (the session
 *                              role claim is never trusted; see lib/admin/authz.ts).
 */
export async function getCustomerRecipientId(): Promise<string | null> {
  const session = await auth();
  const id = session?.user?.id;
  return id && isUuid(id) ? id.toLowerCase() : null;
}

export async function requireAdminRecipientId(): Promise<string | null> {
  return getAdminActorId();
}
