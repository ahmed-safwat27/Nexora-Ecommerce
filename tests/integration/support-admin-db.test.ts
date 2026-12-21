import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";

import { bootPhase8, databaseUrl, type Phase8Context } from "../helpers/phase8-db";

/**
 * Phase 8, administrator side, against real PostgreSQL: inbox views, search, pagination, queue counts, the safe order context, reply
 * rules, audited status changes, the shared read cursor, and authorization that comes from the DATABASE role (the simulated session
 * claims ADMIN for everyone). Assertions are scoped to this file's own rows (a unique tag in the customers' names) because other
 * test files run in parallel against the same database.
 */
describe("Phase 8 administrator support (PostgreSQL)", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, () => {
  let ctx: Phase8Context;
  const tag = `p8a${randomUUID().slice(0, 8)}`;
  let admin: string;
  let admin2: string;
  const convs: Record<"open" | "waiting" | "resolved" | "closed" | "discount", string> = {} as never;
  let orderNumber = "";
  let orderId = "";
  let customerOfOpen = "";

  before(async () => {
    ctx = await bootPhase8();
    admin = await ctx.makeUser("ADMIN", `${tag} Admin One`);
    admin2 = await ctx.makeUser("ADMIN", `${tag} Admin Two`);
    const make = async (label: string, subject: string, over: Record<string, unknown> = {}) => {
      const customer = await ctx.makeUser("USER", `${tag} Customer ${label}`);
      const data = ctx.unwrap(await ctx.create(customer, { subject, ...over }));
      return { customer, id: data.conversationId };
    };
    const order = await ctx.makeOrder(await ctx.makeUser("USER", `${tag} Orderer`));
    orderNumber = order.orderNumber; orderId = order.id;
    // The related order must belong to the customer who opens the conversation: create the order for THAT customer instead.
    const openCustomer = await ctx.makeUser("USER", `${tag} Customer open`);
    customerOfOpen = openCustomer;
    const ownOrder = await ctx.makeOrder(openCustomer);
    orderNumber = ownOrder.orderNumber; orderId = ownOrder.id;
    convs.open = ctx.unwrap(await ctx.create(openCustomer, { subject: `${tag} Alpha refund question`, relatedOrderId: ownOrder.id })).conversationId;
    const waiting = await make("waiting", `${tag} Bravo`);
    convs.waiting = waiting.id;
    ctx.unwrap(await ctx.adminReply(admin, waiting.id, "Please send a photo"));
    const resolved = await make("resolved", `${tag} Charlie`);
    convs.resolved = resolved.id;
    ctx.unwrap(await ctx.setStatus(admin, resolved.id, "RESOLVED"));
    const closed = await make("closed", `${tag} Delta`);
    convs.closed = closed.id;
    ctx.unwrap(await ctx.setStatus(admin, closed.id, "CLOSED"));
    convs.discount = (await make("discount", `${tag} Discount 100%_ ${tag}`)).id;
  });
  after(async () => { await ctx?.cleanup(); });
  beforeEach(() => ctx.resetRateLimits());

  const inbox = (over: Partial<{ view: "all" | "awaiting_support" | "awaiting_customer" | "resolved" | "closed"; q: string; unread: boolean; cursor: unknown; limit: number }> = {}) =>
    ctx.queries.listAdminConversations(ctx.prisma, { view: "all", q: tag, unread: false, ...over });
  const ids = (page: { items: Array<{ id: string }> }) => page.items.map((item) => item.id).sort();

  it("filters the inbox by view", async () => {
    assert.deepEqual(ids(await inbox()), Object.values(convs).sort());
    assert.deepEqual(ids(await inbox({ view: "awaiting_support" })), [convs.open, convs.discount].sort());
    assert.deepEqual(ids(await inbox({ view: "awaiting_customer" })), [convs.waiting]);
    assert.deepEqual(ids(await inbox({ view: "resolved" })), [convs.resolved]);
    assert.deepEqual(ids(await inbox({ view: "closed" })), [convs.closed]);
  });

  it("searches by subject, customer name, customer email and order number, treating % and _ literally", async () => {
    assert.deepEqual(ids(await inbox({ q: `${tag} Alpha` })), [convs.open], "subject");
    assert.deepEqual(ids(await inbox({ q: `${tag} Customer waiting` })), [convs.waiting], "customer name");
    const email = (await ctx.prisma.user.findFirstOrThrow({ where: { id: customerOfOpen }, select: { email: true } })).email;
    assert.deepEqual(ids(await inbox({ q: email.toUpperCase() })), [convs.open], "customer email, case-insensitive");
    assert.deepEqual(ids(await inbox({ q: orderNumber.toLowerCase() })), [convs.open], "order number");
    assert.deepEqual(ids(await inbox({ q: `%_ ${tag}` })), [convs.discount], "wildcards in the term match literally");
    const percent = await inbox({ q: "%", limit: 50 });
    for (const item of percent.items) {
      const text = [item.subject, item.customer.name, item.customer.email, item.relatedOrder?.orderNumber].join("\n");
      assert.ok(text.includes("%"), "q=% must not behave like a match-all wildcard");
    }
    assert.deepEqual(ids(await inbox({ q: `${tag} no-such-thing` })), []);
  });

  it("filters by unread, and the read cursor is shared by all administrators", async () => {
    assert.ok((await inbox({ unread: true })).items.length === 5, "every new customer message is unread for administrators");
    ctx.unwrap(await ctx.as(admin, () => ctx.actions.markAdminSupportReadAction({ conversationId: convs.open })));
    assert.equal((await inbox({ unread: true })).items.some((item) => item.id === convs.open), false);
    const seenByOther = await ctx.queries.getAdminConversation(ctx.prisma, convs.open);
    assert.equal(seenByOther?.unread, false, "a second administrator also sees it as read (shared state, documented)");
    assert.equal((await ctx.queries.getAdminConversation(ctx.prisma, convs.waiting))?.unread, true);
    // the cursor only moves forward
    const before = (await ctx.conversationRow(convs.open)).adminReadSeq;
    ctx.unwrap(await ctx.as(admin2, () => ctx.actions.markAdminSupportReadAction({ conversationId: convs.open, upToSeq: 0 })));
    assert.equal((await ctx.conversationRow(convs.open)).adminReadSeq, before);
    // a customer message after the read makes it unread again
    const customer = (await ctx.conversationRow(convs.open)).customerId;
    ctx.unwrap(await ctx.customerReply(customer, convs.open, "Any news?"));
    assert.equal((await ctx.queries.getAdminConversation(ctx.prisma, convs.open))?.unread, true);
  });

  it("paginates the inbox with a stable keyset and bounded pages", async () => {
    const seen: string[] = [];
    let cursor: unknown;
    let pages = 0;
    do {
      const page = await inbox({ cursor, limit: 2 });
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor && pages < 10);
    assert.equal(pages, 3);
    assert.deepEqual([...seen].sort(), Object.values(convs).sort(), "no skips, no duplicates");
    const times = (await inbox({ limit: 50 })).items.map((item) => item.lastMessageAt);
    assert.deepEqual([...times].sort().reverse(), times, "ordered by latest activity");
    assert.ok((await inbox({ q: "", limit: 100_000 })).items.length <= 50, "page size is capped");
  });

  it("reports plain queue counts, not performance metrics", async () => {
    const summary = await ctx.queries.getAdminQueueSummary(ctx.prisma);
    assert.deepEqual(Object.keys(summary).sort(), ["awaitingCustomer", "awaitingSupport", "closed", "resolved", "withUnread"]);
    assert.ok(summary.awaitingSupport >= 2 && summary.awaitingCustomer >= 1 && summary.resolved >= 1 && summary.closed >= 1 && summary.withUnread >= 1);
    assert.ok(await ctx.queries.countAdminUnreadConversations(ctx.prisma) >= 1);
  });

  it("shows the customer and a SAFE order context, and never the shipping address", async () => {
    const detail = await ctx.queries.getAdminConversation(ctx.prisma, convs.open);
    assert.ok(detail);
    assert.equal(detail.customer.id, customerOfOpen);
    assert.deepEqual(Object.keys(detail.order ?? {}).sort(), ["createdAt", "currency", "id", "orderNumber", "paymentMethod", "paymentStatus", "status", "totalPrice"]);
    assert.equal(detail.order?.orderNumber, orderNumber);
    assert.equal(detail.order?.id, orderId);
    assert.equal(detail.order?.paymentStatus, "PAID");
    assert.equal(detail.order?.totalPrice, "250.00");
    const messages = await ctx.queries.listAdminMessages(ctx.prisma, convs.waiting);
    const wire = JSON.stringify({ detail, messages });
    for (const secret of ["Secret", "Street", "+2010", "11511", "shippingAddress", "passwordHash", "providerPaymentId"]) assert.equal(wire.includes(secret), false, `${secret} must not reach the admin DTO`);
    assert.deepEqual(messages.messages.map((m) => [m.seq, m.senderRole, m.authorName === null ? null : "name"]), [[1, "CUSTOMER", null], [2, "ADMIN", "name"]]);
    for (const message of messages.messages) assert.equal("senderId" in message, false);
  });

  it("lets administrators reply only while OPEN or WAITING_FOR_CUSTOMER, and records an audit event without the message text", async () => {
    const customer = await ctx.makeUser("USER", `${tag} replier`);
    const { conversationId } = ctx.unwrap(await ctx.create(customer, { subject: `${tag} Reply rules` }));
    const text = `confidential-${randomUUID()}`;
    const first = ctx.unwrap(await ctx.adminReply(admin, conversationId, text));
    assert.equal(first.status, "WAITING_FOR_CUSTOMER");
    assert.equal(ctx.unwrap(await ctx.adminReply(admin2, conversationId, "Second reply")).status, "WAITING_FOR_CUSTOMER", "any administrator may reply (shared inbox)");

    const events = await ctx.prisma.adminAuditEvent.findMany({ where: { resourceType: "SupportConversation", resourceId: conversationId, action: "support.admin_replied" } });
    assert.equal(events.length, 2);
    assert.equal(JSON.stringify(events).includes(text), false, "the audit trail never contains the message text");
    assert.deepEqual(Object.keys(events[0].metadata as object).sort(), ["fromStatus", "messageId", "seq", "toStatus"]);

    ctx.unwrap(await ctx.setStatus(admin, conversationId, "RESOLVED"));
    const refusedResolved = await ctx.adminReply(admin, conversationId);
    assert.equal(!refusedResolved.ok && refusedResolved.code, "CONVERSATION_CLOSED", "reopen first");
    ctx.unwrap(await ctx.setStatus(admin, conversationId, "CLOSED"));
    assert.equal(!(await ctx.adminReply(admin, conversationId)).ok, true);
    ctx.unwrap(await ctx.setStatus(admin, conversationId, "OPEN"));
    assert.equal(ctx.unwrap(await ctx.adminReply(admin, conversationId, "Back again")).status, "WAITING_FOR_CUSTOMER");
  });

  it("validates status transitions against the state machine and audits each real change exactly once", async () => {
    const customer = await ctx.makeUser("USER", `${tag} status`);
    const { conversationId } = ctx.unwrap(await ctx.create(customer, { subject: `${tag} Status rules` }));
    const audits = () => ctx.prisma.adminAuditEvent.findMany({ where: { resourceType: "SupportConversation", resourceId: conversationId, action: "support.status_changed" }, orderBy: { createdAt: "asc" } });

    const resolved = ctx.unwrap(await ctx.setStatus(admin, conversationId, "RESOLVED"));
    assert.deepEqual([resolved.from, resolved.to, resolved.changed], ["OPEN", "RESOLVED", true]);
    assert.equal((await audits()).length, 1);

    const again = ctx.unwrap(await ctx.setStatus(admin, conversationId, "RESOLVED"));
    assert.equal(again.changed, false, "choosing the current status is a harmless no-op");
    assert.equal((await audits()).length, 1, "a no-op writes no audit event");

    const invalid = await ctx.setStatus(admin, conversationId, "WAITING_FOR_CUSTOMER");
    assert.equal(!invalid.ok && invalid.code, "INVALID_TRANSITION", "WAITING_FOR_CUSTOMER is only reached by replying");
    ctx.unwrap(await ctx.setStatus(admin, conversationId, "CLOSED"));
    const closedToResolved = await ctx.setStatus(admin, conversationId, "RESOLVED");
    assert.equal(!closedToResolved.ok && closedToResolved.code, "INVALID_TRANSITION");
    const bad = await ctx.setStatus(admin, conversationId, "DELETED");
    assert.equal(!bad.ok && bad.code, "VALIDATION");
    const missing = await ctx.setStatus(admin, randomUUID(), "CLOSED");
    assert.equal(!missing.ok && missing.code, "NOT_FOUND");

    const trail = await audits();
    assert.deepEqual(trail.map((event) => (event.metadata as { toStatus: string }).toStatus), ["RESOLVED", "CLOSED"]);
    assert.equal(trail[0].actorId, admin);
  });

  it("takes authorization from the database role: a customer, a demoted administrator and an anonymous visitor all get FORBIDDEN", async () => {
    const customer = await ctx.makeUser("USER", `${tag} not-admin`);
    const demoted = await ctx.makeUser("ADMIN", `${tag} demoted`);
    const { conversationId } = ctx.unwrap(await ctx.create(customer, { subject: `${tag} Authz` }));
    await ctx.prisma.user.update({ where: { id: demoted }, data: { role: "USER" } });

    for (const actor of [customer, demoted, null]) {
      const reply = await ctx.as(actor, () => ctx.actions.sendAdminSupportReplyAction({ conversationId, content: "x", idempotencyKey: ctx.newKey() }));
      const status = await ctx.as(actor, () => ctx.actions.changeSupportStatusAction({ conversationId, status: "CLOSED" }));
      const read = await ctx.as(actor, () => ctx.actions.markAdminSupportReadAction({ conversationId }));
      for (const result of [reply, status, read]) assert.equal(!result.ok && result.code, "FORBIDDEN");
    }
    const row = await ctx.conversationRow(conversationId);
    assert.equal(row.status, "OPEN");
    assert.equal(row.messageSeq, 1, "nothing was written");
    assert.equal(row.adminReadSeq, 0);
    assert.equal(await ctx.prisma.adminAuditEvent.count({ where: { resourceId: conversationId } }), 0);
  });

  it("limits administrator replies and status changes per administrator", async () => {
    const customer = await ctx.makeUser("USER", `${tag} limited`);
    const { conversationId } = ctx.unwrap(await ctx.create(customer, { subject: `${tag} Limits` }));
    const outcomes: boolean[] = [];
    for (let i = 0; i < 31; i += 1) outcomes.push((await ctx.adminReply(admin, conversationId, `Reply ${i}`)).ok);
    assert.equal(outcomes.filter(Boolean).length, 30);
    const refused = await ctx.adminReply(admin, conversationId, "one too many");
    assert.equal(!refused.ok && refused.code, "RATE_LIMITED");
    assert.equal(ctx.unwrap(await ctx.adminReply(admin2, conversationId, "Different admin, own budget")).replayed, false);
  });
});
