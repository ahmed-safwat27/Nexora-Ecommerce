import { purgeExpiredAnonymousSessions } from "./anonymous";
import { AI_QUOTA_RETENTION_MS } from "./quota";
import type { AiDb } from "./usage";

/**
 * Track B / AI-1: retention and deletion.
 *
 * Rules (documented in docs/nexora-intelligence.md section 13):
 *  - Conversations (and their messages) expire `retentionDays` after the last message: 30 days by default for both
 *    assistants, configurable per assistant (1 to 365). Admin conversations may contain internal business data once
 *    AI-3 lands, so their default is not longer than the customer default.
 *  - The owner can delete a conversation at any time (`deleteConversation`); messages cascade.
 *  - Deleting a user deletes their conversations and messages (foreign key ON DELETE CASCADE).
 *  - Usage rows hold metadata only (no content) and are kept for `usageRetentionDays` (365 by default) for cost
 *    accounting; they survive conversation and user deletion without a way back to the content.
 *  - Quota reservations (`AiQuotaReservation`, the daily-quota ledger) are kept 48 hours and then deleted; enforcement only reads
 *    the last 24 hours, so this never changes a quota decision.
 *  - Anonymous sessions (AI-2, `AiAnonSession` and their messages) live exactly 24 hours from creation and are deleted when expired
 *    (messages cascade); they are unreadable the moment they expire. Their quota reservations follow the 48-hour rule above.
 *  - There is no scheduler in Nexora yet: `purgeExpiredAiData` is a plain function run by `scripts/ai-purge-expired.ts`
 *    (an operator cron or a platform scheduled job). Until it runs, expired conversations are already unreadable
 *    because every read filters on `expiresAt`.
 */
export type PurgeCounts = { conversationsDeleted: number; usageRowsDeleted: number; reservationsDeleted: number; anonymousSessionsDeleted: number };

/** What `purgeExpiredAiData` would delete right now (the script's `--dry-run`). Keep the four filters identical to the purge. */
export async function countExpiredAiData(db: AiDb, args: { now: Date; usageRetentionDays: number }): Promise<PurgeCounts> {
  return {
    conversationsDeleted: await db.aiConversation.count({ where: { expiresAt: { lte: args.now } } }),
    usageRowsDeleted: await db.aiUsageRecord.count({ where: { createdAt: { lt: new Date(args.now.getTime() - args.usageRetentionDays * 86_400_000) } } }),
    reservationsDeleted: await db.aiQuotaReservation.count({ where: { reservedAt: { lt: new Date(args.now.getTime() - AI_QUOTA_RETENTION_MS) } } }),
    anonymousSessionsDeleted: await db.aiAnonSession.count({ where: { expiresAt: { lte: args.now } } }),
  };
}

export async function purgeExpiredAiData(
  db: AiDb,
  args: { now: Date; usageRetentionDays: number },
): Promise<{ conversationsDeleted: number; usageRowsDeleted: number; reservationsDeleted: number; anonymousSessionsDeleted: number }> {
  const conversations = await db.aiConversation.deleteMany({ where: { expiresAt: { lte: args.now } } });
  const usageCutoff = new Date(args.now.getTime() - args.usageRetentionDays * 86_400_000);
  const usage = await db.aiUsageRecord.deleteMany({ where: { createdAt: { lt: usageCutoff } } });
  // Quota reservations only matter inside the 24-hour window; keep 48 hours, then delete.
  const reservations = await db.aiQuotaReservation.deleteMany({ where: { reservedAt: { lt: new Date(args.now.getTime() - AI_QUOTA_RETENTION_MS) } } });
  const anonymousSessionsDeleted = await purgeExpiredAnonymousSessions(db, args.now);
  return { conversationsDeleted: conversations.count, usageRowsDeleted: usage.count, reservationsDeleted: reservations.count, anonymousSessionsDeleted };
}
