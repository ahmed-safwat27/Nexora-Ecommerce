// Shared harness for the Phase 8 (customer support) integration tests (real PostgreSQL).
//
// WHAT IS REAL: Prisma + PostgreSQL (real transactions, `SELECT ... FOR UPDATE` row locks, advisory locks, unique indexes, CHECK
// constraints, the append-only trigger, genuinely parallel connections), the real support service, queries, Server Actions and route
// handlers, and the real Phase 7 notification service. Server Actions authorize against the database role, exactly as in production.
// WHAT IS SIMULATED: only the framework boundary (`server-only`, `next/cache`, `@/auth`). The simulated session deliberately claims
// `role: "ADMIN"` for EVERY signed-in user, so a passing authorization test proves the DATABASE role is what is enforced and the
// session claim is never trusted.
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";

export const databaseUrl = process.env.TEST_DATABASE_URL;
export type PrismaClientT = InstanceType<typeof import("../../lib/generated/prisma/client").PrismaClient>;
export type Phase8Context = Awaited<ReturnType<typeof bootPhase8>>;

const sessionUser = new AsyncLocalStorage<string | null>();

export async function bootPhase8() {
  process.env.DATABASE_URL = databaseUrl;
  const req = createRequire(__filename);
  const stub = (id: string, exports: unknown) => {
    const file = id.startsWith(".") || path.isAbsolute(id) ? id : req.resolve(id);
    req.cache[file] = { id: file, filename: file, loaded: true, exports } as never;
  };
  const revalidated: string[] = [];
  stub("server-only", {});
  stub("next/cache", { revalidatePath(p: string) { revalidated.push(p); }, updateTag() {}, revalidateTag() {}, unstable_cache: (fn: unknown) => fn, cacheTag() {}, cacheLife() {} });
  stub(path.resolve(__dirname, "../../auth.ts"), { auth: async () => { const id = sessionUser.getStore(); return id ? { user: { id, role: "ADMIN" } } : null; } });

  const [{ Pool }, { PrismaPg }, { PrismaClient }, actions, service, queries, rate, notifications, customerRoute, customerThreadRoute, adminRoute, adminThreadRoute] = await Promise.all([
    import("pg"), import("@prisma/adapter-pg"), import("../../lib/generated/prisma/client"),
    import("../../lib/actions/support.actions"), import("../../lib/support/service"), import("../../lib/support/queries"),
    import("../../lib/rate-limit"), import("../../lib/notifications/service"),
    import("../../app/api/support/conversation/route"), import("../../app/api/support/conversation/[id]/route"),
    import("../../app/api/support/admin/conversations/route"), import("../../app/api/support/admin/conversations/[id]/route"),
  ]);
  // A pool of its own (wider than the application's pool of 5) so concurrency tests really run in parallel.
  const pool = new Pool({ connectionString: databaseUrl, max: 12 });
  const prisma: PrismaClientT = new PrismaClient({ adapter: new PrismaPg(pool) });

  // Server logs are captured so a test can prove that no message body is ever logged.
  const realError = console.error;
  const errorLog: unknown[][] = [];
  console.error = (...args: unknown[]) => { errorLog.push(args); };

  const suffix = randomUUID().slice(0, 8);
  let counter = 0;
  const created = { users: [] as string[], orders: [] as string[] };

  async function makeUser(role: "ADMIN" | "USER" = "USER", name?: string) {
    const n = ++counter;
    const user = await prisma.user.create({ data: { email: `p8-${role.toLowerCase()}-${suffix}-${n}@example.com`, name: name ?? `P8 ${role} ${n}`, role } });
    created.users.push(user.id);
    return user.id;
  }

  /** An order (with one payment) owned by `userId`, created directly. Never copy its address anywhere: tests assert that nothing does. */
  async function makeOrder(userId: string, over: { paymentStatus?: "PENDING" | "PAID" | "REFUNDED"; orderStatus?: "PENDING" | "CONFIRMED" | "SHIPPED" | "DELIVERED" | "CANCELLED" } = {}) {
    const n = ++counter;
    const order = await prisma.order.create({
      data: {
        orderNumber: `P8-${suffix}-${n}`.toUpperCase(), checkoutKey: randomUUID(), userId, currency: "EGP", status: over.orderStatus ?? "CONFIRMED",
        shippingAddress: { fullName: "Secret Name", address: "1 Secret Street", city: "Cairo", postalCode: "11511", country: "EG", phone: "+201000000000" },
        paymentMethod: "ONLINE", subtotal: "250.00", shippingPrice: "0.00", taxPrice: "0.00", totalPrice: "250.00",
      },
    });
    created.orders.push(order.id);
    await prisma.payment.create({
      data: { orderId: order.id, provider: "PAYMOB", method: "ONLINE", status: over.paymentStatus ?? "PAID", amount: "250.00", currency: "EGP", providerPaymentId: String(7_000_000 + n), idempotencyKey: randomUUID(), paidAt: new Date() },
    });
    return order;
  }

  /** Runs `fn` as the signed-in user `userId` (the simulated session claims ADMIN for everyone; the database decides). */
  const as = <T>(userId: string | null, fn: () => Promise<T>): Promise<T> => sessionUser.run(userId, fn);

  const newKey = () => randomUUID();
  /** Calls a thread route handler the way Next.js does (`params` is a Promise). */
  const thread = (handler: (request: Request, ctx: { params: Promise<{ id: string }> }) => Promise<Response>, id: string, query = "") =>
    handler(new Request(`https://shop.test/api/thread${query ? `?${query}` : ""}`), { params: Promise.resolve({ id }) });

  // ---- action shortcuts (every call goes through the real Server Action: session, role, rate limit, validation, service) ------------
  const create = (customer: string, over: Record<string, unknown> = {}) => as(customer, () => actions.createSupportConversationAction({
    subject: "Where is my order?", category: "ORDER", relatedOrderId: "", content: "Hello team", idempotencyKey: newKey(), ...over,
  }));
  const customerReply = (customer: string, conversationId: string, content = "Following up", key: string = newKey()) =>
    as(customer, () => actions.sendCustomerSupportMessageAction({ conversationId, content, idempotencyKey: key }));
  const adminReply = (admin: string, conversationId: string, content = "We are on it", key: string = newKey()) =>
    as(admin, () => actions.sendAdminSupportReplyAction({ conversationId, content, idempotencyKey: key }));
  const setStatus = (admin: string, conversationId: string, status: string) => as(admin, () => actions.changeSupportStatusAction({ conversationId, status }));
  const conversationRow = (id: string) => prisma.supportConversation.findUniqueOrThrow({ where: { id } });
  /** Asserts a SupportResult succeeded and returns its data. */
  function unwrap<T>(result: { ok: true; data: T } | { ok: false; code: string }): T {
    if (!result.ok) throw new Error(`expected ok, got ${JSON.stringify(result)}`);
    return result.data;
  }

  async function cleanup() {
    const conversations = (await prisma.supportConversation.findMany({ where: { customerId: { in: created.users } }, select: { id: true } })).map((c) => c.id);
    await prisma.notification.deleteMany({ where: { OR: [{ userId: { in: created.users } }, { resourceId: { in: conversations } }] } });
    await prisma.adminAuditEvent.deleteMany({ where: { actorId: { in: created.users } } });
    await prisma.supportMessage.deleteMany({ where: { OR: [{ conversationId: { in: conversations } }, { senderId: { in: created.users } }] } });
    await prisma.supportConversation.deleteMany({ where: { id: { in: conversations } } });
    await prisma.payment.deleteMany({ where: { orderId: { in: created.orders } } });
    await prisma.order.deleteMany({ where: { id: { in: created.orders } } });
    await prisma.user.deleteMany({ where: { id: { in: created.users } } });
    console.error = realError;
    await prisma.$disconnect();
    await pool.end();
  }

  return {
    prisma, as, makeUser, makeOrder, newKey, thread, cleanup, errorLog, revalidated,
    create, customerReply, adminReply, setStatus, conversationRow, unwrap,
    actions, service, queries, notifications, resetRateLimits: rate.__resetRateLimitsForTests,
    routes: { customer: customerRoute.GET, customerThread: customerThreadRoute.GET, admin: adminRoute.GET, adminThread: adminThreadRoute.GET },
  };
}
