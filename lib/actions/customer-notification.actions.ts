"use server";

import { prisma } from "@/lib/prisma";
import { consumeRateLimit, RATE_LIMITS } from "@/lib/rate-limit";
import { getCustomerRecipientId } from "@/lib/notifications/access";
import { markAllReadFor, markReadFor, refusesRecipientFields, type NotificationActionResult } from "@/lib/notifications/action-core";
import { setNotificationPreferences } from "@/lib/notifications/service";

/**
 * CUSTOMER notification actions. The owner is the Auth.js session user; the audience is fixed to CUSTOMER, so these can neither
 * read nor change an administrator notification, and a recipient id sent by the client is refused.
 */
export async function markCustomerNotificationReadAction(formData: FormData): Promise<NotificationActionResult> {
  const userId = await getCustomerRecipientId();
  if (!userId) return { ok: false, error: "UNAUTHENTICATED" };
  return markReadFor({ userId, audience: "CUSTOMER" }, formData);
}

export async function markAllCustomerNotificationsReadAction(): Promise<NotificationActionResult> {
  const userId = await getCustomerRecipientId();
  if (!userId) return { ok: false, error: "UNAUTHENTICATED" };
  return markAllReadFor({ userId, audience: "CUSTOMER" });
}

export type NotificationPreferencesState = { status: "idle" | "saved" | "error" | "rate_limited" | "unauthenticated"; orderUpdates?: boolean };

/**
 * Saves the signed-in customer's preferences. The only field is `orderUpdates` (a checkbox: present = on). Essential
 * notifications (payments, refunds, cancellations) have no switch and cannot be turned off here or by any other request.
 */
export async function updateNotificationPreferencesAction(_state: NotificationPreferencesState, formData: FormData): Promise<NotificationPreferencesState> {
  const userId = await getCustomerRecipientId();
  if (!userId) return { status: "unauthenticated" };
  if (refusesRecipientFields(formData)) return { status: "error" };
  if (!consumeRateLimit(`notifications:write:CUSTOMER:${userId}`, RATE_LIMITS.NOTIFICATIONS_WRITE_PER_USER).allowed) return { status: "rate_limited" };
  const orderUpdates = formData.get("orderUpdates") !== null;
  try {
    await setNotificationPreferences(prisma, userId, { orderUpdates });
  } catch {
    return { status: "error" };
  }
  return { status: "saved", orderUpdates };
}
