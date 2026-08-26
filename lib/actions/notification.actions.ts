"use server";

import { auth } from "@/auth";
import { isAdminRole } from "@/lib/auth-utils";
import { prisma } from "@/lib/prisma";
import { notificationIdSchema } from "@/lib/validators";

/**
 * Re-checks the ADMIN role against the database on every call, matching the
 * rest of the admin action layer (`admin.actions.ts`, `admin-operations.actions.ts`):
 * the session's role claim is never trusted on its own for authorization.
 */
async function adminUserId(): Promise<string | null> {
  const session = await auth();
  if (!session?.user?.id) return null;
  const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { role: true } });
  return isAdminRole(user?.role) ? session.user.id : null;
}

/**
 * Marks one notification read. Ownership is enforced by including `userId`
 * in the `updateMany` filter, not by checking it separately — an Admin can
 * never mark another Admin's notification this way: the filter simply
 * matches zero rows and the call is a safe, silent no-op. Idempotent by
 * construction (`updateMany` on an already-read row still matches and
 * writes the same values).
 */
export async function markNotificationReadAction(formData: FormData): Promise<void> {
  const userId = await adminUserId();
  if (!userId) return;
  const id = notificationIdSchema.safeParse(formData.get("id"));
  if (!id.success) return;
  await prisma.notification.updateMany({ where: { id: id.data, userId }, data: { isRead: true, readAt: new Date() } });
}

/** Marks every unread notification for the current Admin as read. */
export async function markAllNotificationsReadAction(): Promise<void> {
  const userId = await adminUserId();
  if (!userId) return;
  await prisma.notification.updateMany({ where: { userId, isRead: false }, data: { isRead: true, readAt: new Date() } });
}
