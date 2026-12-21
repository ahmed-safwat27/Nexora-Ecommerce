import "dotenv/config";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../lib/generated/prisma/client";
import { NOTIFICATION_RETENTION_DAYS } from "../lib/notifications/constants";
import { purgeExpiredNotifications } from "../lib/notifications/retention";

/**
 * Deletes EXPIRED in-app notifications (Phase 7 retention policy). Nothing schedules this: an operator runs it by hand, or an
 * owner-approved scheduler calls it (see docs/notifications.md).
 *
 *   npm run notifications:purge                 dry run: counts what WOULD be deleted, deletes nothing
 *   npm run notifications:purge -- --confirm    deletes in bounded batches (idempotent: a second run deletes nothing)
 *
 * It only ever touches the Notification table. It never touches payments, payment events, reconciliation cases, refund
 * records, admin audit events, orders or AI conversations, and it never deletes a customer notification whose order is still open.
 */
const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("DATABASE_URL is not defined. Refusing to continue.");

const confirmed = process.argv.includes("--confirm");
const unknown = process.argv.slice(2).filter((argument) => argument !== "--confirm");
if (unknown.length > 0) throw new Error(`Unknown argument(s): ${unknown.join(", ")}. The only supported option is --confirm.`);

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });

async function main() {
  const { hostname, pathname } = new URL(connectionString as string);
  console.log(`Database: ${hostname}${pathname}`);
  console.log(`Retention (days): ${JSON.stringify(NOTIFICATION_RETENTION_DAYS)}`);
  const result = await purgeExpiredNotifications(prisma, { dryRun: !confirmed });
  console.log(confirmed ? "Deleted:" : "Dry run (nothing deleted). Would delete:", JSON.stringify(result));
  if (!confirmed) console.log("Re-run with --confirm to delete.");
  if (result.truncated) console.log("More rows remain than one run's batch limit; run again.");
}

main().finally(() => prisma.$disconnect());
