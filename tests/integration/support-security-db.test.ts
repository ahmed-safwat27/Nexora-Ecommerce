import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";

import { notificationHref } from "../../lib/notifications/render";
import { bootPhase8, databaseUrl, type Phase8Context } from "../helpers/phase8-db";

/**
 * Phase 8, isolation and security, against real PostgreSQL, through the REAL route handlers and Server Actions. The simulated session
 * claims `role: "ADMIN"` for every signed-in user, so each denial below proves that the DATABASE role (not the claim) is enforced.
 */
describe("Phase 8 support isolation and security (PostgreSQL)", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, () => {
  let ctx: Phase8Context;
  let customerA: string;
  let customerB: string;
  let admin: string;
  let convA: string;
  let convB: string;
  const secretText = `<script>alert("x")</script><img src=x onerror=alert(1)> & "quotes" ${randomUUID()}`;

  before(async () => {
    ctx = await bootPhase8();
    customerA = await ctx.makeUser("USER", "Customer A");
    customerB = await ctx.makeUser("USER", "Customer B");
    admin = await ctx.makeUser("ADMIN", "Agent Smith");
    convA = ctx.unwrap(await ctx.create(customerA, { subject: "A's private matter", content: secretText })).conversationId;
    convB = ctx.unwrap(await ctx.create(customerB, { subject: "B's private matter", content: "B's message" })).conversationId;
    ctx.unwrap(await ctx.adminReply(admin, convA, "Reply to A"));
  });
  after(async () => { await ctx?.cleanup(); });
  beforeEach(() => ctx.resetRateLimits());

  it("never lets customer B read, list, reply to or mark-read customer A's conversation", async () => {
    assert.equal(await ctx.queries.getCustomerConversation(ctx.prisma, customerB, convA), null);
    const window = await ctx.queries.listCustomerMessages(ctx.prisma, customerB, convA);
    assert.deepEqual(window, { messages: [], hasEarlier: false });
    assert.deepEqual((await ctx.queries.listCustomerMessages(ctx.prisma, customerB, convA, { afterSeq: 0 })).messages, []);
    const listed = await ctx.queries.listCustomerConversations(ctx.prisma, customerB, { limit: 50 });
    assert.deepEqual(listed.items.map((item) => item.id), [convB]);

    const before = await ctx.conversationRow(convA);
    const refused = await ctx.customerReply(customerB, convA, "I am not the owner");
    assert.equal(!refused.ok && refused.code, "NOT_FOUND");
    const marked = await ctx.as(customerB, () => ctx.actions.markCustomerSupportReadAction({ conversationId: convA }));
    assert.equal(marked.ok && marked.data.changed, false);
    const after = await ctx.conversationRow(convA);
    assert.equal(after.messageSeq, before.messageSeq, "no message was added");
    assert.equal(after.customerReadSeq, before.customerReadSeq, "A's read cursor was not moved by B");
    assert.equal(await ctx.prisma.supportMessage.count({ where: { senderId: customerB, conversationId: convA } }), 0);
  });

  it("answers a foreign, a missing and a malformed conversation id identically (the response never says whether it exists)", async () => {
    const probe = async (id: string) => {
      const response = await ctx.as(customerB, () => ctx.thread(ctx.routes.customerThread, id));
      return [response.status, await response.text()];
    };
    const foreign = await probe(convA);
    assert.deepEqual(foreign, [404, "Not found"]);
    assert.deepEqual(await probe(randomUUID()), foreign);
    assert.deepEqual(await probe("not-a-uuid"), foreign);
    assert.deepEqual(await probe("' OR 1=1 --"), foreign);

    const replyForeign = await ctx.customerReply(customerB, convA);
    const replyMissing = await ctx.customerReply(customerB, randomUUID());
    assert.deepEqual(replyForeign, replyMissing, "the Server Action answers the same for foreign and missing ids");
    const replyMalformed = await ctx.as(customerB, () => ctx.actions.sendCustomerSupportMessageAction({ conversationId: "../../etc/passwd", content: "x", idempotencyKey: ctx.newKey() }));
    assert.equal(!replyMalformed.ok && replyMalformed.code, "VALIDATION");
  });

  it("serves the owner a thread without identifiers, and the same thread is invisible to everyone else", async () => {
    const owner = await ctx.as(customerA, () => ctx.thread(ctx.routes.customerThread, convA, "afterSeq=0"));
    assert.equal(owner.status, 200);
    assert.equal(owner.headers.get("cache-control"), "no-store");
    const text = await owner.text();
    const body = JSON.parse(text) as { conversation: Record<string, unknown>; messages: Array<Record<string, unknown>> };
    assert.deepEqual(body.messages.map((m) => m.seq), [1, 2]);
    for (const forbidden of ["customerId", "senderId", "adminUnreadCount", "payloadHash", "idempotencyKey", "passwordHash", "Agent Smith", admin, customerA, "@example.com"]) {
      assert.equal(text.includes(forbidden), false, `${forbidden} must not be in a customer response`);
    }
    const anonymous = await ctx.as(null, () => ctx.thread(ctx.routes.customerThread, convA));
    assert.equal(anonymous.status, 401);
    assert.equal(await (await ctx.as(null, () => ctx.routes.customer())).status, 401);
  });

  it("keeps the administrator routes closed to customers (even with an ADMIN session claim), demoted administrators and anonymous visitors", async () => {
    const demoted = await ctx.makeUser("ADMIN", "Soon demoted");
    await ctx.prisma.user.update({ where: { id: demoted }, data: { role: "USER" } });
    const status = async (actor: string | null, handler: "badge" | "thread", id = convA, query = "") => {
      const response = await ctx.as(actor, () => handler === "badge" ? ctx.routes.admin() : ctx.thread(ctx.routes.adminThread, id, query));
      return response.status;
    };
    assert.equal(await status(null, "badge"), 401);
    assert.equal(await status(customerA, "badge"), 403);
    assert.equal(await status(demoted, "badge"), 403);
    for (const actor of [customerA, customerB, demoted]) {
      // 403 whatever the id is: the route cannot be used by a customer to probe which conversations exist.
      for (const id of [convA, convB, randomUUID(), "garbage"]) assert.equal(await status(actor, "thread", id), 403);
    }
    assert.equal(await status(null, "thread"), 403);

    const real = await ctx.as(admin, () => ctx.thread(ctx.routes.adminThread, convB));
    assert.equal(real.status, 200, "a real administrator can read any conversation (shared inbox)");
    assert.equal(real.headers.get("cache-control"), "no-store");
    const body = (await real.json()) as { conversation: { customer: { email: string } }; messages: Array<Record<string, unknown>> };
    assert.ok(body.conversation.customer.email.endsWith("@example.com"));
    for (const message of body.messages) assert.equal("senderId" in message, false);
    assert.equal((await ctx.as(admin, () => ctx.thread(ctx.routes.adminThread, randomUUID()))).status, 404);
    assert.equal((await ctx.as(admin, () => ctx.thread(ctx.routes.adminThread, "garbage"))).status, 404);
    const badge = await ctx.as(admin, () => ctx.routes.admin());
    assert.equal(badge.status, 200);
    const badgeBody = (await badge.json()) as Record<string, unknown>;
    assert.deepEqual(Object.keys(badgeBody), ["unreadConversations"]);
    assert.equal(typeof badgeBody.unreadConversations, "number");
  });

  it("rejects malformed polling windows with 400 instead of widening them", async () => {
    for (const query of ["afterSeq=-1", "afterSeq=abc", "beforeSeq=0", "afterSeq=1&beforeSeq=2", "afterSeq=99999999999", "afterSeq=1.5"]) {
      const asCustomer = await ctx.as(customerA, () => ctx.thread(ctx.routes.customerThread, convA, query));
      const asAdmin = await ctx.as(admin, () => ctx.thread(ctx.routes.adminThread, convA, query));
      assert.equal(asCustomer.status, 400, `customer ${query}`);
      assert.equal(asAdmin.status, 400, `admin ${query}`);
    }
  });

  it("bounds polling with a per-user rate limit (429), not per IP header", async () => {
    let limited = 0;
    for (let i = 0; i < 125; i += 1) {
      const response = await ctx.as(customerB, () => ctx.routes.customer());
      if (response.status === 429) limited += 1;
    }
    assert.ok(limited >= 5, `expected the badge poll to be limited after 120 per minute, saw ${limited} refusals`);
    const other = await ctx.as(customerA, () => ctx.routes.customer());
    assert.equal(other.status, 200, "another user is unaffected");
  });

  it("stores and returns message text verbatim as plain text (nothing is interpreted or rewritten)", async () => {
    const stored = await ctx.prisma.supportMessage.findFirstOrThrow({ where: { conversationId: convA, seq: 1 } });
    assert.equal(stored.content, secretText, "no HTML escaping, stripping or Markdown processing is applied on write");
    const response = await ctx.as(customerA, () => ctx.thread(ctx.routes.customerThread, convA));
    const body = (await response.json()) as { messages: Array<{ content: string }> };
    assert.equal(body.messages[0].content, secretText);
    assert.equal(response.headers.get("content-type")?.includes("application/json"), true, "served as JSON, never as HTML");
  });

  it("exposes no internal notes: customer-facing and admin-facing shapes are fixed allow-lists", async () => {
    const detail = await ctx.queries.getCustomerConversation(ctx.prisma, customerA, convA);
    assert.deepEqual(Object.keys(detail ?? {}).sort(), ["canReply", "category", "createdAt", "id", "lastMessageAt", "lastMessagePreview", "latestFromSupport", "messageSeq", "ownReadSeq", "relatedOrder", "status", "subject", "supportReadSeq", "unread"]);
    const adminDetail = await ctx.queries.getAdminConversation(ctx.prisma, convA);
    assert.deepEqual(Object.keys(adminDetail ?? {}).sort(), ["canReply", "category", "createdAt", "customer", "customerReadSeq", "id", "lastMessageAt", "lastMessagePreview", "messageSeq", "order", "ownReadSeq", "relatedOrder", "status", "subject", "unread"]);
    const columns = await ctx.prisma.$queryRaw<Array<{ column_name: string }>>`SELECT column_name FROM information_schema.columns WHERE table_name IN ('SupportConversation', 'SupportMessage')`;
    assert.equal(columns.some((c) => /note|internal|private/i.test(c.column_name)), false, "the schema has no notes column that could leak");
  });

  it("keeps customer and administrator notifications strictly separate", async () => {
    const rows = await ctx.prisma.notification.findMany({ where: { resourceId: convA }, select: { userId: true, audience: true, type: true, resourceType: true, orderId: true, params: true, title: true, message: true, dedupeKey: true, resourceId: true } });
    const customerRows = rows.filter((row) => row.audience === "CUSTOMER");
    const adminRows = rows.filter((row) => row.audience === "ADMIN");
    assert.ok(customerRows.length >= 1 && adminRows.length >= 1);
    assert.ok(customerRows.every((row) => row.userId === customerA && row.type === "SUPPORT_REPLY_RECEIVED"), "the customer only receives replies addressed to them");
    const adminIds = new Set((await ctx.prisma.user.findMany({ where: { role: "ADMIN" }, select: { id: true } })).map((u) => u.id));
    assert.ok(adminRows.every((row) => adminIds.has(row.userId) && row.type === "SUPPORT_MESSAGE_RECEIVED"), "only administrators receive the customer's message");
    assert.equal(customerRows.some((row) => adminIds.has(row.userId)) , false);
    assert.equal(await ctx.prisma.notification.count({ where: { resourceId: convA, userId: customerB } }), 0, "customer B receives nothing about A's conversation");
    for (const row of rows) {
      assert.equal(row.resourceType, "SUPPORT_CONVERSATION");
      assert.equal(row.orderId, null);
      const blob = JSON.stringify(row);
      assert.equal(blob.includes(secretText), false, "no message content in a notification");
      assert.equal(blob.includes("Reply to A"), false);
      const href = notificationHref({ audience: row.audience, resourceType: row.resourceType, resourceId: row.resourceId, params: row.params as Record<string, unknown> });
      assert.equal(href, row.audience === "CUSTOMER" ? `/account/support/${convA}` : `/admin/support/${convA}`);
    }
  });

  it("does not log message text when something fails", async () => {
    const marker = `LOGGED-${randomUUID()}`;
    await ctx.customerReply(customerA, "not-a-uuid", marker);
    await ctx.customerReply(customerA, convA, marker, "not-a-key");
    const result = await ctx.service.sendCustomerMessage({ $transaction: () => { throw Object.assign(new Error(marker), { code: "X" }); } } as never, customerA, { conversationId: convA, content: marker, idempotencyKey: ctx.newKey() });
    assert.equal(!result.ok && result.code, "UNAVAILABLE");
    assert.equal(JSON.stringify(result).includes(marker), false, "exception text never reaches the caller");
    assert.equal(JSON.stringify(ctx.errorLog).includes(marker), false, "nor the server log");
  });
});
