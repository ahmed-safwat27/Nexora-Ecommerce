import "dotenv/config";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../lib/generated/prisma/client";
import { countExpiredAiData, purgeExpiredAiData } from "../lib/intelligence/retention";

/**
 * Track B / AI-1 retention job: deletes expired AI conversations and anonymous sessions (messages cascade), quota
 * reservations older than 48 hours, and usage rows older than the usage-retention window. There is no scheduler in Nexora yet, so run this from an operator cron or a platform
 * scheduled job (for example daily): `npx tsx scripts/ai-purge-expired.ts`.
 *
 * It deletes only the AI tables ("AiConversation", "AiMessage", "AiAnonSession", "AiAnonMessage", "AiUsageRecord", "AiQuotaReservation"); it never reads or modifies any
 * Commerce table. `--dry-run` reports what would be deleted without deleting.
 */
async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is not defined. Refusing to continue.");

  // Same variable and bounds as the application's configuration (30 to 1825 days, default 365). It is read here
  // directly so that previously stored data keeps being purged even while the feature itself is switched off.
  const configured = Number(process.env.NEXORA_AI_USAGE_RETENTION_DAYS);
  const usageRetentionDays = Number.isInteger(configured) && configured >= 30 && configured <= 1825 ? configured : 365;

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  try {
    const now = new Date();
    if (process.argv.includes("--dry-run")) {
      console.log(JSON.stringify({ dryRun: true, wouldDelete: await countExpiredAiData(prisma, { now, usageRetentionDays }) }));
      return;
    }
    console.log(JSON.stringify({ dryRun: false, ...(await purgeExpiredAiData(prisma, { now, usageRetentionDays })) }));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error("ai-purge-expired failed:", error instanceof Error ? error.name : "UnknownError");
  process.exitCode = 1;
});
