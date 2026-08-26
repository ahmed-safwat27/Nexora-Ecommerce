import "dotenv/config";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../lib/generated/prisma/client";

const connectionString = process.env.DATABASE_URL;
const isConfirmed = process.argv.includes("--confirm");
const ADMIN_ROLE = "ADMIN";

function databaseDetails(url: string) {
  const parsed = new URL(url);
  return { hostname: parsed.hostname, database: parsed.pathname.slice(1) || "(default)" };
}

if (!connectionString) {
  throw new Error("DATABASE_URL is not defined. Refusing to continue.");
}

if (process.env.NODE_ENV !== "development") {
  throw new Error("This cleanup requires NODE_ENV=development. Refusing to continue.");
}

if (isConfirmed && process.env.ALLOW_DEV_DATA_CLEANUP !== "true") {
  throw new Error("Set ALLOW_DEV_DATA_CLEANUP=true to confirm this development-only cleanup.");
}

const adapter = new PrismaPg({ connectionString });
const prisma = new PrismaClient({ adapter });

const countModels = [
  ["User", () => prisma.user.count()],
  ["Account", () => prisma.account.count()],
  ["Session", () => prisma.session.count()],
  ["VerificationToken", () => prisma.verificationToken.count()],
  ["Product", () => prisma.product.count()],
  ["ProductImage", () => prisma.productImage.count()],
  ["ProductVariant", () => prisma.productVariant.count()],
  ["InventoryTransaction", () => prisma.inventoryTransaction.count()],
  ["Category", () => prisma.category.count()],
  ["Coupon", () => prisma.coupon.count()],
  ["Cart", () => prisma.cart.count()],
  ["Order", () => prisma.order.count()],
  ["OrderItem", () => prisma.orderItem.count()],
  ["Payment", () => prisma.payment.count()],
  ["PaymentEvent", () => prisma.paymentEvent.count()],
  ["Notification", () => prisma.notification.count()],
  ["AdminAuditEvent", () => prisma.adminAuditEvent.count()],
  ["SupportConversation", () => prisma.supportConversation.count()],
  ["SupportMessage", () => prisma.supportMessage.count()],
] as const;

type CountKey = (typeof countModels)[number][0];
type Counts = Record<CountKey, number>;

async function readCounts(): Promise<Counts> {
  const values = await Promise.all(countModels.map(([, query]) => query()));
  return Object.fromEntries(countModels.map(([name], index) => [name, values[index]])) as Counts;
}

async function readAdminUsers() {
  return prisma.user.findMany({
    where: { role: ADMIN_ROLE },
    select: { id: true, email: true, name: true, role: true, password: true },
    orderBy: { email: "asc" },
  });
}

function printCounts(counts: Counts, admins: Awaited<ReturnType<typeof readAdminUsers>>) {
  console.log("Database target (safe metadata only):", databaseDetails(connectionString!));
  console.log("Protected ADMIN users:");
  console.table(admins.map(({ id, email, name, role, password }) => ({ id, email, name, role, hasPassword: Boolean(password) })));
  console.log("Affected/deleted counts:");
  console.table(
    Object.entries(counts).map(([table, count]) => ({
      table,
      count,
      action: table === "User" ? "Delete non-ADMIN users only" : table === "Account" || table === "Session" ? "Delete non-ADMIN records only" : "Delete all records",
    })),
  );
}

async function main() {
  const before = await readCounts();
  const admins = await readAdminUsers();

  if (admins.length === 0) {
    throw new Error("No ADMIN user exists. Refusing to continue.");
  }

  printCounts(before, admins);

  if (!isConfirmed) {
    console.log("Preview only. No data was changed. Re-run with --confirm and ALLOW_DEV_DATA_CLEANUP=true to execute.");
    return;
  }

  const adminIds = admins.map((admin) => admin.id);

  await prisma.$transaction(async (tx) => {
    // Remove children first because Payment -> Order and InventoryTransaction
    // -> ProductVariant use Restrict, while several other relations cascade.
    await tx.paymentEvent.deleteMany();
    await tx.notification.deleteMany();
    await tx.orderItem.deleteMany();
    await tx.payment.deleteMany();
    await tx.order.deleteMany();

    await tx.supportMessage.deleteMany();
    await tx.supportConversation.deleteMany();
    await tx.inventoryTransaction.deleteMany();
    await tx.adminAuditEvent.deleteMany();

    await tx.productImage.deleteMany();
    await tx.productVariant.deleteMany();
    await tx.product.deleteMany();
    await tx.category.deleteMany();
    await tx.coupon.deleteMany();
    await tx.cart.deleteMany();

    await tx.verificationToken.deleteMany();
    await tx.account.deleteMany({ where: { userId: { notIn: adminIds } } });
    await tx.session.deleteMany({ where: { userId: { notIn: adminIds } } });
    await tx.user.deleteMany({ where: { id: { notIn: adminIds } } });
  });

  const after = await readCounts();
  const adminsAfter = await readAdminUsers();
  console.log("Final verification:");
  console.table(Object.entries(after).map(([table, count]) => ({ table, count })));
  console.log("Protected ADMIN users after cleanup:");
  console.table(adminsAfter.map(({ id, email, name, role, password }) => ({ id, email, name, role, hasPassword: Boolean(password) })));

  const businessTables: CountKey[] = [
    "VerificationToken",
    "Product",
    "ProductImage",
    "ProductVariant",
    "InventoryTransaction",
    "Category",
    "Coupon",
    "Cart",
    "Order",
    "OrderItem",
    "Payment",
    "PaymentEvent",
    "Notification",
    "AdminAuditEvent",
    "SupportConversation",
    "SupportMessage",
  ];
  if (businessTables.some((table) => after[table] !== 0)) {
    throw new Error("Unexpected non-zero post-cleanup count.");
  }
  if (adminsAfter.length !== admins.length || adminsAfter.some((admin, index) => admin.id !== admins[index]?.id || admin.role !== ADMIN_ROLE || !admin.password)) {
    throw new Error("ADMIN preservation verification failed.");
  }
}

main()
  .catch((error) => {
    console.error("Development cleanup failed:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
