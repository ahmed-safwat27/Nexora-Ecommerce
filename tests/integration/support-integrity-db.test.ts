import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";

import { renderNotificationContent } from "../../lib/notifications/render";
import { bootPhase8, databaseUrl, type Phase8Context, type PrismaClientT } from "../helpers/phase8-db";

/**
 * Phase 8, integrity, concurrency and notifications, against real PostgreSQL with genuinely parallel connections (the harness pool
 * has 12). Covers idempotency (replay, conflict, scoping), gapless per-conversation sequencing under contention, the append-only
 * trigger and CHECK constraints, same-transaction rollback when a notification cannot be written, and notification identity/content.
 */
describe("Phase 8 support integrity and notifications (PostgreSQL)", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, () => {
  let ctx: Phase8Context;
  let admin: string;
  before(async () => {
    ctx = await bootPhase8();
    admin = await ctx.makeUser("ADMIN", "Integrity Admin");
  });
  after(async () => { await ctx?.cleanup(); });
  beforeEach(() => ctx.resetRateLimits());

  const input = (over: Record<string, unknown> = {}) => ({ subject: "Integrity subject", category: "OTHER" as const, relatedOrderId: null, content: "First message", idempotencyKey: ctx.newKey(), ...over });
  const newConversation = async (customer?: string) => {
    const owner = customer ?? await ctx.makeUser("USER");
    const created = ctx.unwrap(await ctx.service.createCustomerConversation(ctx.prisma, owner, input()));
    return { customer: owner, conversationId: created.conversationId };
  };
  const notificationsFor = (userId: string, resourceId: string) => ctx.prisma.notification.findMany({ where: { userId, resourceId }, orderBy: { createdAt: "asc" } });

  /** A database handle whose transactions fail when they try to write a notification (everything else is real). */
  const failingNotifications = (prisma: PrismaClientT) => ({
    $transaction: (fn: (tx: unknown) => Promise<unknown>, options?: unknown) => prisma.$transaction((tx) => fn(new Proxy(tx, {
      get(target, prop) {
        if (prop === "notification") return { createMany: async () => { throw new Error("injected notification failure"); }, findMany: async () => [] };
        const value = (target as never)[prop];
        return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    })), options as never),
  }) as never;

  // ---- idempotency ----------------------------------------------------------------------------------------------------------
  it("makes creating a conversation idempotent: a replay returns the stored result and creates and notifies nothing more", async () => {
    const customer = await ctx.makeUser("USER");
    const key = ctx.newKey();
    const first = ctx.unwrap(await ctx.service.createCustomerConversation(ctx.prisma, customer, input({ idempotencyKey: key })));
    const again = ctx.unwrap(await ctx.service.createCustomerConversation(ctx.prisma, customer, input({ idempotencyKey: key })));
    assert.equal(first.replayed, false);
    assert.equal(again.replayed, true);
    assert.equal(again.conversationId, first.conversationId);
    assert.equal(again.messageId, first.messageId);
    assert.equal(await ctx.prisma.supportConversation.count({ where: { customerId: customer } }), 1);
    assert.equal(await ctx.prisma.supportMessage.count({ where: { conversationId: first.conversationId } }), 1);
    assert.equal((await notificationsFor(admin, first.conversationId)).length, 1, "the replay did not notify again");

    for (const changed of [{ content: "Different text" }, { subject: "Different subject" }, { category: "PAYMENT" }]) {
      const conflict = await ctx.service.createCustomerConversation(ctx.prisma, customer, input({ idempotencyKey: key, ...changed }));
      assert.equal(!conflict.ok && conflict.code, "IDEMPOTENCY_CONFLICT", JSON.stringify(changed));
    }
    assert.equal(await ctx.prisma.supportConversation.count({ where: { customerId: customer } }), 1, "a conflicting reuse of a key creates nothing");
  });

  it("makes replies idempotent per author, and returns the original answer even after the conversation was closed", async () => {
    const { customer, conversationId } = await newConversation();
    const key = ctx.newKey();
    const first = ctx.unwrap(await ctx.customerReply(customer, conversationId, "Same text", key));
    const again = ctx.unwrap(await ctx.customerReply(customer, conversationId, "Same text", key));
    assert.deepEqual([first.replayed, again.replayed], [false, true]);
    assert.equal(again.messageId, first.messageId);
    assert.equal(again.seq, first.seq);
    const conflict = await ctx.customerReply(customer, conversationId, "Other text", key);
    assert.equal(!conflict.ok && conflict.code, "IDEMPOTENCY_CONFLICT");

    // The same UUID used by a DIFFERENT author is a different operation.
    const adminOwn = ctx.unwrap(await ctx.adminReply(admin, conversationId, "Admin text", key));
    assert.equal(adminOwn.replayed, false);
    assert.equal(ctx.unwrap(await ctx.adminReply(admin, conversationId, "Admin text", key)).replayed, true);

    ctx.unwrap(await ctx.setStatus(admin, conversationId, "CLOSED"));
    assert.equal(ctx.unwrap(await ctx.customerReply(customer, conversationId, "Same text", key)).replayed, true, "a retry of an accepted message is not turned into an error by a later close");
    const fresh = await ctx.customerReply(customer, conversationId, "A new message");
    assert.equal(!fresh.ok && fresh.code, "CONVERSATION_CLOSED");
    assert.equal(await ctx.prisma.supportMessage.count({ where: { conversationId } }), 3, "customer, customer, admin: nothing else was stored");
  });

  // ---- concurrency ----------------------------------------------------------------------------------------------------------
  it("stores exactly one message when the same send arrives 12 times in parallel", async () => {
    const { customer, conversationId } = await newConversation();
    const key = ctx.newKey();
    const results = await Promise.all(Array.from({ length: 12 }, () => ctx.service.sendCustomerMessage(ctx.prisma, customer, { conversationId, content: "Double click", idempotencyKey: key })));
    assert.ok(results.every((result) => result.ok), JSON.stringify(results.filter((r) => !r.ok)));
    const data = results.map((result) => ctx.unwrap(result));
    assert.equal(data.filter((d) => !d.replayed).length, 1, "exactly one request wrote the message");
    assert.equal(new Set(data.map((d) => d.messageId)).size, 1);
    assert.equal(await ctx.prisma.supportMessage.count({ where: { conversationId, idempotencyKey: key } }), 1);
    assert.equal((await ctx.conversationRow(conversationId)).messageSeq, 2);
  });

  it("creates one conversation when the same creation arrives 8 times in parallel", async () => {
    const customer = await ctx.makeUser("USER");
    const key = ctx.newKey();
    const results = await Promise.all(Array.from({ length: 8 }, () => ctx.service.createCustomerConversation(ctx.prisma, customer, input({ idempotencyKey: key }))));
    assert.ok(results.every((result) => result.ok), JSON.stringify(results.filter((r) => !r.ok)));
    assert.equal(new Set(results.map((r) => ctx.unwrap(r).conversationId)).size, 1);
    assert.equal(await ctx.prisma.supportConversation.count({ where: { customerId: customer } }), 1);
  });

  it("assigns gapless, unique, ordered sequence numbers when both sides write in parallel", async () => {
    const { customer, conversationId } = await newConversation();
    const jobs = [
      ...Array.from({ length: 10 }, (_, i) => ctx.service.sendCustomerMessage(ctx.prisma, customer, { conversationId, content: `customer ${i}`, idempotencyKey: ctx.newKey() })),
      ...Array.from({ length: 10 }, (_, i) => ctx.service.sendAdminReply(ctx.prisma, admin, { conversationId, content: `admin ${i}`, idempotencyKey: ctx.newKey() })),
    ];
    const results = await Promise.all(jobs);
    assert.ok(results.every((result) => result.ok), JSON.stringify(results.filter((r) => !r.ok)));
    const messages = await ctx.prisma.supportMessage.findMany({ where: { conversationId }, orderBy: { seq: "asc" } });
    assert.deepEqual(messages.map((m) => m.seq), Array.from({ length: 21 }, (_, i) => i + 1), "1..21 with no gap and no duplicate");
    for (let i = 1; i < messages.length; i += 1) assert.ok(messages[i].createdAt >= messages[i - 1].createdAt, "timestamps never go backwards");
    const row = await ctx.conversationRow(conversationId);
    assert.equal(row.messageSeq, 21);
    assert.equal(row.lastCustomerSeq, Math.max(...messages.filter((m) => m.senderRole === "CUSTOMER").map((m) => m.seq)));
    assert.equal(row.lastAdminSeq, Math.max(...messages.filter((m) => m.senderRole === "ADMIN").map((m) => m.seq)));
    assert.equal(row.lastMessageAt.getTime(), messages[messages.length - 1].createdAt.getTime());
  });

  it("stays consistent when a status change races a customer reply (no deadlock, no lost update)", async () => {
    for (let i = 0; i < 10; i += 1) {
      const { customer, conversationId } = await newConversation();
      const [status, message] = await Promise.all([
        ctx.service.changeConversationStatus(ctx.prisma, admin, conversationId, "RESOLVED"),
        ctx.service.sendCustomerMessage(ctx.prisma, customer, { conversationId, content: "racing", idempotencyKey: ctx.newKey() }),
      ]);
      assert.ok(status.ok && message.ok, JSON.stringify({ status, message }));
      const row = await ctx.conversationRow(conversationId);
      assert.ok(row.status === "RESOLVED" || row.status === "OPEN", `unexpected status ${row.status}`);
      assert.equal(row.messageSeq, 2);
      assert.equal(await ctx.prisma.adminAuditEvent.count({ where: { resourceId: conversationId, action: "support.status_changed" } }), 1);
      if (row.status === "OPEN") assert.equal(ctx.unwrap(message).reopened, true, "OPEN after RESOLVED means the reply reopened it");
    }
  });

  // ---- database guarantees ----------------------------------------------------------------------------------------------------
  it("keeps messages append-only and rejects invalid rows in the database itself", async () => {
    const { customer, conversationId } = await newConversation();
    const message = await ctx.prisma.supportMessage.findFirstOrThrow({ where: { conversationId } });
    await assert.rejects(ctx.prisma.$executeRaw`UPDATE "SupportMessage" SET "content" = 'edited' WHERE "id" = ${message.id}::uuid`, /append-only|immutable|cannot/i);
    await assert.rejects(ctx.prisma.$executeRaw`UPDATE "SupportMessage" SET "senderRole" = 'ADMIN' WHERE "id" = ${message.id}::uuid`);
    await assert.rejects(ctx.prisma.$executeRaw`UPDATE "SupportMessage" SET "seq" = 99 WHERE "id" = ${message.id}::uuid`);
    await assert.rejects(ctx.prisma.$executeRaw`UPDATE "SupportMessage" SET "senderId" = ${admin}::uuid WHERE "id" = ${message.id}::uuid`);
    assert.equal((await ctx.prisma.supportMessage.findUniqueOrThrow({ where: { id: message.id } })).content, "First message");

    const row = (over: Record<string, unknown>) => ctx.prisma.supportMessage.create({ data: { conversationId, senderId: customer, senderRole: "CUSTOMER", content: "ok", seq: 50, ...over } as never });
    await assert.rejects(row({ content: "   " }), "blank content");
    await assert.rejects(row({ seq: 0 }), "seq must be >= 1");
    await assert.rejects(row({ idempotencyKey: randomUUID() }), "a key without a payload hash");
    await assert.rejects(row({ seq: 1 }), "duplicate (conversationId, seq)");
    await assert.rejects(ctx.prisma.supportConversation.update({ where: { id: conversationId }, data: { subject: "x".repeat(121) } }), "subject length");
  });

  // ---- atomicity with notifications ---------------------------------------------------------------------------------------------
  it("rolls everything back and stays retryable when the notification cannot be written", async () => {
    const marker = `ROLLBACK-${randomUUID()}`;
    const customer = await ctx.makeUser("USER");

    // create
    const key = ctx.newKey();
    const failedCreate = await ctx.service.createCustomerConversation(failingNotifications(ctx.prisma), customer, input({ idempotencyKey: key, content: marker }));
    assert.equal(!failedCreate.ok && failedCreate.code, "UNAVAILABLE");
    assert.equal(!failedCreate.ok && failedCreate.retryable, true);
    assert.equal(await ctx.prisma.supportConversation.count({ where: { customerId: customer } }), 0, "no conversation without its notification");
    assert.equal(await ctx.prisma.supportMessage.count({ where: { idempotencyKey: key } }), 0);
    const retried = ctx.unwrap(await ctx.service.createCustomerConversation(ctx.prisma, customer, input({ idempotencyKey: key, content: marker })));
    assert.equal(retried.replayed, false, "the failed attempt did not consume the key");
    assert.equal(ctx.unwrap(await ctx.service.createCustomerConversation(ctx.prisma, customer, input({ idempotencyKey: key, content: marker }))).replayed, true);
    const { conversationId } = retried;

    // customer reply, admin reply, status change
    const before = await ctx.conversationRow(conversationId);
    const replyKey = ctx.newKey();
    const failedReply = await ctx.service.sendCustomerMessage(failingNotifications(ctx.prisma), customer, { conversationId, content: marker, idempotencyKey: replyKey });
    const failedAdmin = await ctx.service.sendAdminReply(failingNotifications(ctx.prisma), admin, { conversationId, content: marker, idempotencyKey: ctx.newKey() });
    const failedStatus = await ctx.service.changeConversationStatus(failingNotifications(ctx.prisma), admin, conversationId, "RESOLVED");
    for (const result of [failedReply, failedAdmin, failedStatus]) {
      assert.equal(!result.ok && result.code, "UNAVAILABLE");
      assert.equal(!result.ok && result.retryable, true);
    }
    const after = await ctx.conversationRow(conversationId);
    assert.equal(after.messageSeq, before.messageSeq);
    assert.equal(after.status, before.status);
    assert.equal(after.lastAdminSeq, before.lastAdminSeq);
    assert.equal(after.lastMessagePreview, before.lastMessagePreview);
    assert.equal(await ctx.prisma.adminAuditEvent.count({ where: { resourceId: conversationId } }), 0, "no audit event survives a rolled-back action");
    assert.equal(ctx.unwrap(await ctx.service.sendCustomerMessage(ctx.prisma, customer, { conversationId, content: marker, idempotencyKey: replyKey })).replayed, false, "the retry with the same key then succeeds once");
    assert.equal(JSON.stringify(ctx.errorLog).includes(marker), false, "failures never log message text");
  });

  // ---- notification identity and content ----------------------------------------------------------------------------------------
  it("notifies with stable identities tied to the persisted message, without content, and never on reads or no-ops", async () => {
    const customer = await ctx.makeUser("USER");
    const body = `private-body-${randomUUID()}`;
    const created = ctx.unwrap(await ctx.service.createCustomerConversation(ctx.prisma, customer, input({ category: "PAYMENT", content: body })));
    const { conversationId } = created;

    const [first] = await notificationsFor(admin, conversationId);
    assert.equal(first.type, "SUPPORT_MESSAGE_RECEIVED");
    assert.equal(first.audience, "ADMIN");
    assert.equal(first.dedupeKey, `support:${created.messageId}:received`);
    assert.deepEqual(first.params, { category: "PAYMENT", isNew: true });
    assert.equal(first.resourceType, "SUPPORT_CONVERSATION");
    assert.equal(first.orderId, null);

    const followUp = ctx.unwrap(await ctx.customerReply(customer, conversationId, body));
    const adminRows = await notificationsFor(admin, conversationId);
    assert.equal(adminRows.length, 2);
    assert.deepEqual(adminRows[1].params, { category: "PAYMENT", isNew: false });
    assert.equal(adminRows[1].dedupeKey, `support:${followUp.messageId}:received`);
    ctx.unwrap(await ctx.customerReply(customer, conversationId, body, (await ctx.prisma.supportMessage.findUniqueOrThrow({ where: { id: followUp.messageId } })).idempotencyKey!));
    assert.equal((await notificationsFor(admin, conversationId)).length, 2, "a replay does not notify again");

    const reply = ctx.unwrap(await ctx.adminReply(admin, conversationId, body));
    let customerRows = await notificationsFor(customer, conversationId);
    assert.equal(customerRows.length, 1);
    assert.equal(customerRows[0].type, "SUPPORT_REPLY_RECEIVED");
    assert.equal(customerRows[0].audience, "CUSTOMER");
    assert.equal(customerRows[0].dedupeKey, `support:${reply.messageId}:reply`);
    assert.deepEqual(customerRows[0].params, {});

    const total = async () => ctx.prisma.notification.count({ where: { resourceId: conversationId } });
    const baseline = await total();
    ctx.unwrap(await ctx.as(customer, () => ctx.actions.markCustomerSupportReadAction({ conversationId })));
    ctx.unwrap(await ctx.as(admin, () => ctx.actions.markAdminSupportReadAction({ conversationId })));
    assert.equal(await total(), baseline, "reading notifies nobody");

    ctx.unwrap(await ctx.setStatus(admin, conversationId, "RESOLVED"));
    assert.equal(await total(), baseline + 1);
    ctx.unwrap(await ctx.setStatus(admin, conversationId, "RESOLVED"));
    assert.equal(await total(), baseline + 1, "a no-op status change notifies nobody");
    ctx.unwrap(await ctx.setStatus(admin, conversationId, "CLOSED"));
    ctx.unwrap(await ctx.setStatus(admin, conversationId, "OPEN"));

    customerRows = await notificationsFor(customer, conversationId);
    const statusRows = customerRows.filter((row) => row.type === "SUPPORT_STATUS_CHANGED");
    assert.deepEqual(statusRows.map((row) => (row.params as { status: string }).status), ["RESOLVED", "CLOSED", "OPEN"]);
    const audits = await ctx.prisma.adminAuditEvent.findMany({ where: { resourceId: conversationId, action: "support.status_changed" }, orderBy: { createdAt: "asc" } });
    assert.deepEqual(statusRows.map((row) => row.dedupeKey), audits.map((event) => `support:${event.id}:status`), "status notifications are keyed by the audit event");

    // localized rendering at read time, and no content or financial promise in any rendered text
    for (const row of [first, adminRows[1], customerRows[0], ...statusRows]) {
      const renderable = { audience: row.audience, type: row.type, orderId: row.orderId, resourceType: row.resourceType, resourceId: row.resourceId, params: row.params, title: row.title, message: row.message } as never;
      const en = renderNotificationContent("en", renderable);
      const ar = renderNotificationContent("ar", renderable);
      assert.ok(en.title && en.message && ar.title && ar.message);
      assert.notEqual(en.title, ar.title);
      assert.match(`${ar.title}${ar.message}`, /[\u0600-\u06FF]/);
      for (const text of [en.title, en.message, ar.title, ar.message, row.title, row.message]) {
        assert.equal(text.includes(body), false, "no message text in a notification");
        assert.doesNotMatch(text, /refund|استرداد|reimburs/i, "never implies that money moved");
      }
    }
  });

  it("never touches payments, orders or refunds, whatever a support message says", async () => {
    const customer = await ctx.makeUser("USER");
    const order = await ctx.makeOrder(customer, { paymentStatus: "PAID", orderStatus: "DELIVERED" });
    const payment = await ctx.prisma.payment.findFirstOrThrow({ where: { orderId: order.id } });
    const snapshot = async () => JSON.stringify({
      payment: await ctx.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } }),
      order: await ctx.prisma.order.findUniqueOrThrow({ where: { id: order.id } }),
      refunds: await ctx.prisma.paymentRefundRecord.count({ where: { paymentId: payment.id } }),
      operations: await ctx.prisma.paymentRefundOperation.count({ where: { paymentId: payment.id } }),
      cases: await ctx.prisma.paymentReconciliationCase.count({ where: { paymentId: payment.id } }),
      events: await ctx.prisma.paymentEvent.count({ where: { paymentId: payment.id } }),
    });
    const before = await snapshot();
    const { conversationId } = ctx.unwrap(await ctx.create(customer, { subject: "Refund please", category: "PAYMENT", relatedOrderId: order.id, content: "I want my money back, refund me now" }));
    ctx.unwrap(await ctx.adminReply(admin, conversationId, "Your refund has been processed"));
    ctx.unwrap(await ctx.customerReply(customer, conversationId, "Thank you, I have received the refund"));
    ctx.unwrap(await ctx.setStatus(admin, conversationId, "RESOLVED"));
    ctx.unwrap(await ctx.setStatus(admin, conversationId, "CLOSED"));
    assert.equal(await snapshot(), before, "payment, order, refund, reconciliation and event data are byte-for-byte unchanged");
  });
});
