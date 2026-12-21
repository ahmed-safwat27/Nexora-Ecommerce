import type { Prisma } from "@/lib/generated/prisma/client";
import { NOTIFICATION_PURGE_BATCH_SIZE, NOTIFICATION_RETENTION_DAYS } from "./constants";

/**
 * Notification retention (Phase 7).
 *
 * Notifications are a convenience feed, not a ledger. Nothing financial lives only here: payments, payment events,
 * reconciliation cases, refund records and the admin audit trail are separate tables this module never touches.
 *
 * Policy (days are proposals pending an owner decision; see docs/notifications.md):
 *   customer, read    deleted 90 days after they were read
 *   customer, unread  deleted 180 days after creation
 *   admin,    read    deleted 30 days after they were read
 *   admin,    unread  deleted 90 days after creation
 * A customer notification about an order that is still open (not DELIVERED or CANCELLED) is NEVER purged, whatever its age.
 *
 * `purgeExpiredNotifications` is idempotent and safe to run concurrently with itself (rows are deleted by id, so a second run
 * finds nothing left) and with live traffic. It is bounded: each pass deletes at most `batchSize` rows per rule, for at most
 * `maxBatches` passes. NOTHING RUNS IT AUTOMATICALLY: an operator must schedule `npm run notifications:purge -- --confirm`.
 */

export type PurgeDb = Pick<Prisma.TransactionClient, "notification">;

export type PurgeOptions = { now?: Date; dryRun?: boolean; batchSize?: number; maxBatches?: number };
export type PurgeResult = { dryRun: boolean; customerRead: number; customerUnread: number; adminRead: number; adminUnread: number; total: number; truncated: boolean };

const DAY_MS = 86_400_000;

export async function purgeExpiredNotifications(db: PurgeDb, options: PurgeOptions = {}): Promise<PurgeResult> {
  const now = options.now ?? new Date();
  const dryRun = options.dryRun ?? true;
  const batchSize = Math.min(Math.max(Math.trunc(options.batchSize ?? NOTIFICATION_PURGE_BATCH_SIZE), 1), 5000);
  const maxBatches = Math.min(Math.max(Math.trunc(options.maxBatches ?? 50), 1), 1000);
  const cutoff = (days: number) => new Date(now.getTime() - days * DAY_MS);
  const settledOrder: Prisma.NotificationWhereInput = { OR: [{ orderId: null }, { order: { status: { in: ["DELIVERED", "CANCELLED"] } } }] };

  const rules: Array<{ key: keyof Omit<PurgeResult, "dryRun" | "total" | "truncated">; where: Prisma.NotificationWhereInput }> = [
    { key: "customerRead", where: { audience: "CUSTOMER", isRead: true, readAt: { lt: cutoff(NOTIFICATION_RETENTION_DAYS.customerRead) }, createdAt: { lt: cutoff(NOTIFICATION_RETENTION_DAYS.customerRead) }, ...settledOrder } },
    { key: "customerUnread", where: { audience: "CUSTOMER", isRead: false, createdAt: { lt: cutoff(NOTIFICATION_RETENTION_DAYS.customerUnread) }, ...settledOrder } },
    { key: "adminRead", where: { audience: "ADMIN", isRead: true, readAt: { lt: cutoff(NOTIFICATION_RETENTION_DAYS.adminRead) }, createdAt: { lt: cutoff(NOTIFICATION_RETENTION_DAYS.adminRead) } } },
    { key: "adminUnread", where: { audience: "ADMIN", isRead: false, createdAt: { lt: cutoff(NOTIFICATION_RETENTION_DAYS.adminUnread) } } },
  ];

  const result: PurgeResult = { dryRun, customerRead: 0, customerUnread: 0, adminRead: 0, adminUnread: 0, total: 0, truncated: false };
  for (const rule of rules) {
    if (dryRun) { result[rule.key] = await db.notification.count({ where: rule.where }); continue; }
    for (let pass = 0; pass < maxBatches; pass += 1) {
      const batch = await db.notification.findMany({ where: rule.where, select: { id: true }, orderBy: { createdAt: "asc" }, take: batchSize });
      if (batch.length === 0) break;
      const { count } = await db.notification.deleteMany({ where: { id: { in: batch.map((row) => row.id) }, ...rule.where } });
      result[rule.key] += count;
      if (batch.length < batchSize) break;
      if (pass === maxBatches - 1) result.truncated = true;
    }
  }
  result.total = result.customerRead + result.customerUnread + result.adminRead + result.adminUnread;
  return result;
}
