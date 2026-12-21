import "server-only";

import { prisma } from "@/lib/prisma";
import { consumeRateLimit, RATE_LIMITS } from "@/lib/rate-limit";
import type { NotificationAudienceName } from "./constants";
import { isUuid } from "./definitions";
import { countUnread, markAllNotificationsRead, markNotificationRead } from "./service";

/**
 * The state-changing operations on a notification inbox, shared by the customer and administrator Server Actions. The caller
 * has already authenticated/authorized and passes the recipient it derived on the server. Both operations are scoped by
 * (recipient, audience) inside the UPDATE itself, so an id that belongs to someone else, or to the other audience, matches
 * nothing; the result never says which of "not yours", "not found" and "already read" happened.
 */

export type NotificationActionResult =
  | { ok: true; unreadCount: number }
  | { ok: false; error: "UNAUTHENTICATED" | "INVALID_REQUEST" | "RATE_LIMITED" };

/** Form fields that would try to name a recipient or audience. They are refused outright, never ignored silently. */
const FORBIDDEN_FIELDS = ["userId", "recipientId", "recipient", "audience", "ownerId", "adminId", "customerId"] as const;

export const refusesRecipientFields = (formData: FormData) => FORBIDDEN_FIELDS.some((field) => formData.has(field));

function limited(scope: { userId: string; audience: NotificationAudienceName }): boolean {
  return !consumeRateLimit(`notifications:write:${scope.audience}:${scope.userId}`, RATE_LIMITS.NOTIFICATIONS_WRITE_PER_USER).allowed;
}

export async function markReadFor(scope: { userId: string; audience: NotificationAudienceName }, formData: FormData): Promise<NotificationActionResult> {
  const id = formData.get("id");
  if (refusesRecipientFields(formData) || typeof id !== "string" || !isUuid(id)) return { ok: false, error: "INVALID_REQUEST" };
  if (limited(scope)) return { ok: false, error: "RATE_LIMITED" };
  await markNotificationRead(prisma, { ...scope, id: id.toLowerCase() });
  return { ok: true, unreadCount: await countUnread(prisma, scope) };
}

export async function markAllReadFor(scope: { userId: string; audience: NotificationAudienceName }): Promise<NotificationActionResult> {
  if (limited(scope)) return { ok: false, error: "RATE_LIMITED" };
  await markAllNotificationsRead(prisma, scope);
  return { ok: true, unreadCount: await countUnread(prisma, scope) };
}
