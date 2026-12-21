"use server";

import { requireAdminRecipientId } from "@/lib/notifications/access";
import { markAllReadFor, markReadFor, type NotificationActionResult } from "@/lib/notifications/action-core";

/**
 * ADMINISTRATOR notification actions. The administrator is re-verified against the database role on every call
 * (`requireAdminRecipientId`, never the session claim), and the audience is fixed to ADMIN, so these can neither read nor
 * change a customer's notifications. A recipient id sent by the client is refused.
 */
export async function markNotificationReadAction(formData: FormData): Promise<NotificationActionResult> {
  const userId = await requireAdminRecipientId();
  if (!userId) return { ok: false, error: "UNAUTHENTICATED" };
  return markReadFor({ userId, audience: "ADMIN" }, formData);
}

/** Marks every unread ADMIN notification of the current administrator as read. */
export async function markAllNotificationsReadAction(): Promise<NotificationActionResult> {
  const userId = await requireAdminRecipientId();
  if (!userId) return { ok: false, error: "UNAUTHENTICATED" };
  return markAllReadFor({ userId, audience: "ADMIN" });
}
