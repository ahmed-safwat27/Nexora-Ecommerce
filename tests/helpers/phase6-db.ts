// Shared harness for the Phase 6 integration tests (real PostgreSQL).
//
// WHAT IS REAL: Prisma + PostgreSQL (real transactions, row locks, unique indexes, CHECK constraints, genuinely parallel
// connections), the real webhook route handler, the real event processor, the real reconciliation/refund services and the real
// Server Actions (their authorization runs against the database role).
// WHAT IS SIMULATED: only the framework boundary (`server-only`, `next/cache`, `@/auth`) and `globalThis.fetch`, which is
// replaced by a recorder so a test can PROVE that nothing ever calls Paymob. Callbacks are signed with a TEST secret the way
// Paymob signs them. NOTHING HERE IS A REAL PAYMOB TRANSACTION.
import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";

export const databaseUrl = process.env.TEST_DATABASE_URL;
export const HMAC_SECRET = "hmac_test_phase6";
export const INTEGRATION_ID = "424242";

export type PrismaClientT = InstanceType<typeof import("../../lib/generated/prisma/client").PrismaClient>;

export const sessionUser = new AsyncLocalStorage<string | null>();

export type Phase6Context = Awaited<ReturnType<typeof bootPhase6>>;

export async function bootPhase6() {
  process.env.DATABASE_URL = databaseUrl;
  Object.assign(process.env, {
    PAYMENT_PROVIDER: "PAYMOB", PAYMOB_BASE_URL: "https://accept.paymob.test", PAYMOB_SECRET_KEY: "sk_test_phase6_secret", PAYMOB_PUBLIC_KEY: "pk_test_phase6",
    PAYMOB_HMAC_SECRET: HMAC_SECRET, PAYMOB_INTEGRATION_ID: INTEGRATION_ID,
  });
  const req = createRequire(__filename);
  const stub = (id: string, exports: unknown) => {
    const file = id.startsWith(".") || path.isAbsolute(id) ? id : req.resolve(id);
    req.cache[file] = { id: file, filename: file, loaded: true, exports } as never;
  };
  const revalidated: string[] = [];
  stub("server-only", {});
  // redirect() throws in Next.js; the stub does the same so tests can tell "succeeded and redirected" from a returned error.
  stub("next/navigation", { redirect(location: string) { throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;replace;${location};307;` }); }, notFound() { throw new Error("NEXT_NOT_FOUND"); } });
  stub("next/cache", { revalidatePath(p: string) { revalidated.push(p); }, updateTag() {}, revalidateTag() {}, unstable_cache: (fn: unknown) => fn, cacheTag() {}, cacheLife() {} });
  stub(path.resolve(__dirname, "../../auth.ts"), { auth: async () => { const id = sessionUser.getStore(); return id ? { user: { id, role: "ADMIN" } } : null; } });

  const [{ Pool }, { PrismaPg }, { PrismaClient }, utils, route, events, money] = await Promise.all([
    import("pg"), import("@prisma/adapter-pg"), import("../../lib/generated/prisma/client"),
    import("../../lib/payments/providers/paymob-utils"), import("../../app/api/payments/paymob/webhook/route"),
    import("../../lib/payments/events"), import("../../lib/commerce/money"),
  ]);
  const pool = new Pool({ connectionString: databaseUrl, max: 12 });
  const prisma: PrismaClientT = new PrismaClient({ adapter: new PrismaPg(pool) });

  // ---- recorders ---------------------------------------------------------------------------------------------
  const realFetch = globalThis.fetch;
  const realError = console.error;
  const realInfo = console.info;
  const fetchCalls: string[] = [];
  const errorLog: Array<[string, unknown]> = [];
  globalThis.fetch = (async (input: unknown) => { fetchCalls.push(String(input)); throw new Error("Network access is not allowed in tests."); }) as typeof fetch;
  console.error = (...args: unknown[]) => { errorLog.push([String(args[0]), args[1]]); };
  console.info = () => {};

  const suffix = randomUUID().slice(0, 8);
  let counter = 0;
  const txnBase = 800_000 + Math.floor(Math.random() * 100_000_000);
  let txn = txnBase;
  const created = { users: [] as string[], orders: [] as string[], products: [] as string[], variants: [] as string[], categories: [] as string[], coupons: [] as string[] };

  async function makeUser(role: "ADMIN" | "USER" = "USER") {
    const n = ++counter;
    const user = await prisma.user.create({ data: { email: `p6-${role.toLowerCase()}-${suffix}-${n}@example.com`, name: `P6 ${role} ${n}`, role } });
    created.users.push(user.id);
    return user.id;
  }

  type PaymentOverrides = {
    status?: "PENDING" | "AUTHORIZED" | "PAID" | "FAILED" | "CANCELLED" | "PARTIALLY_REFUNDED" | "REFUNDED";
    provider?: "PAYMOB" | "COD" | "STRIPE";
    amount?: string; currency?: string; paidAt?: Date | null; orderStatus?: "PENDING" | "CONFIRMED" | "SHIPPED" | "DELIVERED" | "CANCELLED"; createdAt?: Date;
    providerPaymentId?: string | null; userId?: string;
  };
  /** An order with one payment, created directly (checkout is covered by the Phase 4F/5.x suites). */
  async function makeOrder(over: PaymentOverrides = {}) {
    const n = ++counter;
    const userId = over.userId ?? (await makeUser());
    const amount = over.amount ?? "250.00";
    const currency = over.currency ?? "EGP";
    const status = over.status ?? "PAID";
    const provider = over.provider ?? "PAYMOB";
    const providerPaymentId = over.providerPaymentId === undefined ? (provider === "PAYMOB" ? String(5_000_000 + Math.floor(Math.random() * 1_000_000) + n) : null) : over.providerPaymentId;
    const order = await prisma.order.create({
      data: {
        orderNumber: `P6-${suffix}-${n}`.toUpperCase(), checkoutKey: randomUUID(), userId, currency, status: over.orderStatus ?? "CONFIRMED",
        shippingAddress: { fullName: "Test Customer", address: "1 Test St", city: "Cairo", postalCode: "11511", country: "EG", phone: "+201000000000" },
        paymentMethod: provider === "COD" ? "COD" : "ONLINE", subtotal: amount, shippingPrice: "0.00", taxPrice: "0.00", totalPrice: amount,
        ...(over.createdAt ? { createdAt: over.createdAt } : {}),
      },
    });
    created.orders.push(order.id);
    const payment = await prisma.payment.create({
      data: {
        orderId: order.id, provider, method: provider === "COD" ? "COD" : "ONLINE", status, amount, currency, providerPaymentId, idempotencyKey: randomUUID(),
        paidAt: over.paidAt === undefined ? (["PAID", "PARTIALLY_REFUNDED", "REFUNDED"].includes(status) ? new Date() : null) : over.paidAt,
        ...(over.createdAt ? { createdAt: over.createdAt } : {}),
      },
    });
    return { userId, order, payment };
  }

  // ---- Paymob callbacks, signed with the TEST secret -----------------------------------------------------------
  const cents = (value: { toFixed(n: number): string }) => money.moneyToCents(value.toFixed(2));
  function transaction(order: { orderNumber: string; totalPrice: { toFixed(n: number): string } }, payment: { providerPaymentId: string | null; currency?: string }, over: Record<string, unknown> = {}) {
    return {
      amount_cents: cents(order.totalPrice), created_at: "2026-12-05T10:00:00.000000", currency: payment.currency ?? "EGP", error_occured: false, has_parent_transaction: false, id: ++txn,
      integration_id: Number(INTEGRATION_ID), is_3d_secure: true, is_auth: false, is_capture: false, is_refunded: false, is_standalone_payment: true, is_voided: false,
      order: { id: Number(payment.providerPaymentId), merchant_order_id: order.orderNumber }, owner: 1, pending: false,
      source_data: { pan: "2346", sub_type: "MasterCard", type: "card" }, success: true, ...over,
    };
  }
  const sign = (obj: unknown) => createHmac("sha512", HMAC_SECRET).update(utils.canonicalPaymobHmac(obj)).digest("hex");
  async function deliver(obj: unknown, options: { hmac?: string | null; type?: string } = {}) {
    const hmac = options.hmac === undefined ? sign(obj) : options.hmac;
    const url = `https://shop.test/api/payments/paymob/webhook${hmac === null ? "" : `?hmac=${hmac}`}`;
    const response = await route.POST(new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: options.type ?? "TRANSACTION", obj }) }));
    return { status: response.status, json: await response.json() as { accepted?: boolean; result?: string; error?: string } };
  }

  /** Audit events of one resource, oldest first. */
  const auditOf = (resourceType: string, resourceId: string) => prisma.adminAuditEvent.findMany({ where: { resourceType, resourceId }, orderBy: { createdAt: "asc" } });
  const cases = (where: Record<string, unknown> = {}) => prisma.paymentReconciliationCase.findMany({ where, orderBy: { createdAt: "asc" } });

  async function cleanup() {
    globalThis.fetch = realFetch; console.error = realError; console.info = realInfo;
    const ordersIds = created.orders;
    const payments = (await prisma.payment.findMany({ where: { orderId: { in: ordersIds } }, select: { id: true } })).map((p) => p.id);
    await prisma.paymentRefundRecord.deleteMany({ where: { paymentId: { in: payments } } });
    await prisma.paymentRefundOperation.deleteMany({ where: { paymentId: { in: payments } } });
    await prisma.paymentReconciliationCase.deleteMany({ where: { OR: [{ paymentId: { in: payments } }, { providerEventId: { contains: suffix } }] } });
    // Cases that never had a payment (unknown payment, integration mismatch) are found by the transaction ids this run issued.
    await prisma.$executeRaw`DELETE FROM "PaymentReconciliationCase" WHERE "providerEventId" ~ '^transaction:[0-9]+' AND substring("providerEventId" from '^transaction:([0-9]+)')::bigint BETWEEN ${txnBase} AND ${txn}`;
    await prisma.adminAuditEvent.deleteMany({ where: { actorId: { in: created.users } } });
    await prisma.paymentEvent.deleteMany({ where: { paymentId: { in: payments } } });
    await prisma.notification.deleteMany({ where: { OR: [{ orderId: { in: ordersIds } }, { userId: { in: created.users } }] } });
    await prisma.inventoryTransaction.deleteMany({ where: { OR: [{ variantId: { in: created.variants } }, { actorId: { in: created.users } }] } });
    await prisma.payment.deleteMany({ where: { id: { in: payments } } });
    await prisma.orderItem.deleteMany({ where: { orderId: { in: ordersIds } } });
    await prisma.order.deleteMany({ where: { id: { in: ordersIds } } });
    await prisma.productVariant.deleteMany({ where: { id: { in: created.variants } } });
    await prisma.product.deleteMany({ where: { id: { in: created.products } } });
    await prisma.category.deleteMany({ where: { id: { in: created.categories } } });
    await prisma.coupon.deleteMany({ where: { id: { in: created.coupons } } });
    await prisma.user.deleteMany({ where: { id: { in: created.users } } });
    await prisma.$disconnect();
    await pool.end();
  }

  return { prisma, pool, utils, route, events, money, suffix, created, makeUser, makeOrder, transaction, sign, deliver, cents, auditOf, cases, cleanup, fetchCalls, errorLog, revalidated, next: () => ++counter, nextTxn: () => ++txn };
}
