import "server-only";

import type { Prisma } from "@/lib/generated/prisma/client";
import {
  MAX_ADMIN_RECIPIENTS, NOTIFICATION_AUDIENCES, UNREAD_COUNT_CAP, type NotificationAudienceName,
} from "./constants";
import { encodeCursor, type NotificationCursor } from "./cursor";
import {
  buildNotificationDraft, canonicalParams, isUuid, NOTIFICATION_AUDIENCE_OF, NotificationValidationError, PARAM_SCHEMAS,
  type NotificationDraft, type NotificationEvent,
} from "./definitions";
import { renderNotificationContent, type RenderableNotification } from "./render";

/**
 * Central notification service (Phase 7). Server-only: no Server Action, API route or component accepts a notification type,
 * recipient or parameters from a client, so a client can never construct a trusted notification. Domain code (order, payment,
 * inventory and reconciliation services) calls `emitToCustomer` / `emitToAdmins` with a typed event derived from state it has
 * just written.
 *
 * Where emission happens and why there is no outbox: every source event is committed by a database transaction that Nexora
 * itself runs (checkout, the payment-event processor, order status, COD collection, refund recording, stock changes,
 * reconciliation). Emission takes the SAME transaction client, so the notification row commits atomically with the business
 * fact: it can never exist before the event is committed, never be lost after it, and a rolled-back event leaves none.
 * Retries are owned by the callers that already retry (the provider redelivers a webhook that returned 5xx; checkout replays by
 * `checkoutKey`), and `UNIQUE (userId, dedupeKey)` makes the retried emit a no-op. There is no external delivery to retry, so
 * no queue, no worker and no untracked promise.
 */

export type NotificationDb = Pick<Prisma.TransactionClient, "notification" | "user" | "notificationPreference">;
type ReadDb = Pick<Prisma.TransactionClient, "notification">;

export type EmitResult = {
  created: number;
  /** Rows that already existed with the same event identity and equal content (the normal outcome of a retry). */
  duplicates: number;
  /** Rows that already existed with the same event identity but DIFFERENT content. The first writer wins; nothing is overwritten. */
  conflicts: string[];
  /** Optional notifications not created because the customer switched that category off. */
  skippedByPreference: number;
};

const EMPTY_RESULT: EmitResult = { created: 0, duplicates: 0, conflicts: [], skippedByPreference: 0 };

// ---- Recipients ------------------------------------------------------------------------------------------------------
/**
 * Every administrator, read from the database. There is a single shared `ADMIN` role and no assignment model, so an
 * administrator event goes to all administrators (each with an independent read state). Bounded by MAX_ADMIN_RECIPIENTS.
 */
export async function resolveAdminRecipientIds(db: Pick<NotificationDb, "user">): Promise<string[]> {
  const admins = await db.user.findMany({ where: { role: "ADMIN" }, select: { id: true }, orderBy: { id: "asc" }, take: MAX_ADMIN_RECIPIENTS + 1 });
  if (admins.length > MAX_ADMIN_RECIPIENTS) {
    console.error("notifications.admin_recipients_truncated", { limit: MAX_ADMIN_RECIPIENTS });
    admins.length = MAX_ADMIN_RECIPIENTS;
  }
  return admins.map((admin) => admin.id);
}

// ---- Writing ---------------------------------------------------------------------------------------------------------
/**
 * Persists drafts idempotently. Safe to call any number of times, concurrently, with the same drafts: one row per
 * (recipient, event identity). Throws on invalid drafts and on database failure (so the surrounding business transaction
 * rolls back and its own retry mechanism re-drives it); it never swallows a persistence error.
 */
export async function emitNotifications(db: NotificationDb, drafts: readonly NotificationDraft[]): Promise<EmitResult> {
  if (drafts.length === 0) return EMPTY_RESULT;

  // Defense in depth: re-validate what the builder produced (audience/type agreement, parameter schema, identifiers).
  for (const draft of drafts) {
    if (NOTIFICATION_AUDIENCE_OF[draft.type] !== draft.audience || !NOTIFICATION_AUDIENCES.includes(draft.audience)) throw new NotificationValidationError("INVALID_TYPE", "audience does not match the type");
    if (!isUuid(draft.userId) || !isUuid(draft.resourceId) || (draft.orderId !== null && !isUuid(draft.orderId))) throw new NotificationValidationError("INVALID_RESOURCE", "identifier is not a UUID");
    if (!PARAM_SCHEMAS[draft.type].safeParse(draft.params).success) throw new NotificationValidationError("INVALID_PARAMS", draft.type);
  }

  // Optional categories can be switched off by their owner. Essential notifications skip this check entirely.
  const optional = drafts.filter((draft) => !draft.essential && draft.audience === "CUSTOMER");
  let optedOut = new Set<string>();
  if (optional.length > 0) {
    const rows = await db.notificationPreference.findMany({ where: { userId: { in: [...new Set(optional.map((d) => d.userId))] }, orderUpdates: false }, select: { userId: true } });
    optedOut = new Set(rows.map((row) => row.userId));
  }
  const deliverable = drafts.filter((draft) => draft.essential || draft.audience !== "CUSTOMER" || !optedOut.has(draft.userId));
  const skippedByPreference = drafts.length - deliverable.length;
  if (deliverable.length === 0) return { ...EMPTY_RESULT, skippedByPreference };

  const data: Prisma.NotificationCreateManyInput[] = deliverable.map((draft) => {
    const snapshot = renderNotificationContent("en", { ...draft, title: "", message: "" });
    return {
      userId: draft.userId, audience: draft.audience, type: draft.type, orderId: draft.orderId, resourceType: draft.resourceType,
      resourceId: draft.resourceId, dedupeKey: draft.dedupeKey, params: draft.params, title: snapshot.title, message: snapshot.message,
    };
  });

  // ON CONFLICT DO NOTHING against UNIQUE (userId, dedupeKey): the database, not application code, is the idempotency guard.
  const { count } = await db.notification.createMany({ data, skipDuplicates: true });
  if (count === deliverable.length) return { created: count, duplicates: 0, conflicts: [], skippedByPreference };

  // Some rows already existed. A retry carries identical content; different content under the same identity is a bug
  // (or a replay with altered data), reported once and never applied.
  const existing = await db.notification.findMany({
    where: { OR: deliverable.map((draft) => ({ userId: draft.userId, dedupeKey: draft.dedupeKey })) },
    select: { userId: true, dedupeKey: true, type: true, resourceId: true, params: true },
  });
  const byIdentity = new Map(existing.map((row) => [`${row.userId}|${row.dedupeKey}`, row]));
  const conflicts: string[] = [];
  for (const draft of deliverable) {
    const row = byIdentity.get(`${draft.userId}|${draft.dedupeKey}`);
    if (row && (row.type !== draft.type || row.resourceId !== draft.resourceId || canonicalParams(row.params) !== canonicalParams(draft.params))) conflicts.push(draft.dedupeKey);
  }
  if (conflicts.length > 0) console.error("notifications.idempotency_conflict", { count: conflicts.length, firstKey: conflicts[0] });
  return { created: count, duplicates: deliverable.length - count - conflicts.length, conflicts, skippedByPreference };
}

/** Notifies the owner of an order. `customerId` comes from the persisted order, never from a request. */
export async function emitToCustomer(db: NotificationDb, customerId: string, event: NotificationEvent): Promise<EmitResult> {
  const draft = buildNotificationDraft(customerId, event);
  if (draft.audience !== "CUSTOMER") throw new NotificationValidationError("INVALID_TYPE", "not a customer notification");
  return emitNotifications(db, [draft]);
}

/** Notifies every administrator. The recipients come from the database, never from a request. */
export async function emitToAdmins(db: NotificationDb, event: NotificationEvent): Promise<EmitResult> {
  const adminIds = await resolveAdminRecipientIds(db);
  const drafts = adminIds.map((adminId) => buildNotificationDraft(adminId, event));
  if (drafts.some((draft) => draft.audience !== "ADMIN")) throw new NotificationValidationError("INVALID_TYPE", "not an administrator notification");
  return emitNotifications(db, drafts);
}

// ---- Reading ---------------------------------------------------------------------------------------------------------
export type StoredNotification = RenderableNotification & { id: string; isRead: boolean; createdAt: Date };
export type NotificationPage = { items: StoredNotification[]; nextCursor: string | null };

/**
 * One keyset page, newest first, ordered by the unique pair (createdAt, id) so pages never skip or repeat a row. The recipient
 * and audience are part of every query; `limit` is validated by the caller and capped here again.
 */
export async function listNotifications(db: ReadDb, query: { userId: string; audience: NotificationAudienceName; limit: number; cursor?: NotificationCursor | null }): Promise<NotificationPage> {
  const limit = Math.min(Math.max(Math.trunc(query.limit) || 1, 1), 50);
  const after = query.cursor ?? null;
  const rows = await db.notification.findMany({
    where: {
      userId: query.userId, audience: query.audience,
      ...(after ? { OR: [{ createdAt: { lt: after.createdAt } }, { createdAt: after.createdAt, id: { lt: after.id } }] } : {}),
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    select: { id: true, type: true, audience: true, params: true, resourceType: true, resourceId: true, title: true, message: true, isRead: true, createdAt: true },
  });
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { items: page, nextCursor: rows.length > limit && last ? encodeCursor({ createdAt: last.createdAt, id: last.id }) : null };
}

/** Unread count, computed over at most UNREAD_COUNT_CAP rows of the partial index (the badge shows "99+" beyond that). */
export async function countUnread(db: ReadDb, scope: { userId: string; audience: NotificationAudienceName }): Promise<number> {
  return db.notification.count({ where: { userId: scope.userId, audience: scope.audience, isRead: false }, take: UNREAD_COUNT_CAP });
}

/**
 * Marks one notification read. Scoped by recipient AND audience in the WHERE clause, so another user's id (or an
 * administrator id used through the customer path) matches nothing. Returns whether a row changed; callers must not reveal
 * the difference between "not yours", "not found" and "already read".
 */
export async function markNotificationRead(db: ReadDb, scope: { userId: string; audience: NotificationAudienceName; id: string }): Promise<boolean> {
  if (!isUuid(scope.id) || !isUuid(scope.userId)) return false;
  const { count } = await db.notification.updateMany({ where: { id: scope.id, userId: scope.userId, audience: scope.audience, isRead: false }, data: { isRead: true, readAt: new Date() } });
  return count === 1;
}

/** Marks every unread notification of one recipient and audience as read. */
export async function markAllNotificationsRead(db: ReadDb, scope: { userId: string; audience: NotificationAudienceName }): Promise<number> {
  if (!isUuid(scope.userId)) return 0;
  const { count } = await db.notification.updateMany({ where: { userId: scope.userId, audience: scope.audience, isRead: false }, data: { isRead: true, readAt: new Date() } });
  return count;
}

// ---- Preferences -----------------------------------------------------------------------------------------------------
export type NotificationPreferences = { orderUpdates: boolean };
export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = { orderUpdates: true };

export async function getNotificationPreferences(db: Pick<NotificationDb, "notificationPreference">, userId: string): Promise<NotificationPreferences> {
  if (!isUuid(userId)) return DEFAULT_NOTIFICATION_PREFERENCES;
  const row = await db.notificationPreference.findUnique({ where: { userId }, select: { orderUpdates: true } });
  return row ?? DEFAULT_NOTIFICATION_PREFERENCES;
}

export async function setNotificationPreferences(db: Pick<NotificationDb, "notificationPreference">, userId: string, preferences: NotificationPreferences): Promise<void> {
  if (!isUuid(userId)) throw new NotificationValidationError("INVALID_RECIPIENT", "user is not a UUID");
  await db.notificationPreference.upsert({ where: { userId }, create: { userId, orderUpdates: preferences.orderUpdates }, update: { orderUpdates: preferences.orderUpdates } });
}
