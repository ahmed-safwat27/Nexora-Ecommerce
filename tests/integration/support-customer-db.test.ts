import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";

import type { SupportResult } from "../../lib/support/model";
import { bootPhase8, databaseUrl, type Phase8Context } from "../helpers/phase8-db";

/**
 * Phase 8, customer side, against real PostgreSQL: creating conversations, ownership of the related order, validation, the
 * conversation list and its keyset pagination, the timeline DTO, replies and the state machine, read cursors and rate limits.
 * Skipped (not failed) when TEST_DATABASE_URL is unset, like every other PostgreSQL integration test.
 */
function unwrap<T>(result: SupportResult<T>): T {
  assert.equal(result.ok, true, JSON.stringify(result));
  return (result as { ok: true; data: T }).data;
}

describe("Phase 8 customer support (PostgreSQL)", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, () => {
  let ctx: Phase8Context;
  before(async () => { ctx = await bootPhase8(); });
  after(async () => { await ctx?.cleanup(); });
  beforeEach(() => ctx.resetRateLimits());

  const create = (customer: string, over: Record<string, unknown> = {}) => ctx.as(customer, () => ctx.actions.createSupportConversationAction({
    subject: "Where is my order?", category: "ORDER", relatedOrderId: "", content: "Hello team", idempotencyKey: ctx.newKey(), ...over,
  }));
  const reply = (customer: string, conversationId: string, content = "Following up") => ctx.as(customer, () => ctx.actions.sendCustomerSupportMessageAction({ conversationId, content, idempotencyKey: ctx.newKey() }));
  const adminReply = (admin: string, conversationId: string, content = "We are on it") => ctx.as(admin, () => ctx.actions.sendAdminSupportReplyAction({ conversationId, content, idempotencyKey: ctx.newKey() }));
  const setStatus = (admin: string, conversationId: string, status: string) => ctx.as(admin, () => ctx.actions.changeSupportStatusAction({ conversationId, status }));
  const conversationRow = (id: string) => ctx.prisma.supportConversation.findUniqueOrThrow({ where: { id } });

  it("creates the conversation and its first message atomically, and never writes an automatic reply", async () => {
    const customer = await ctx.makeUser("USER");
    await ctx.makeUser("ADMIN"); // an administrator exists, so a fake "admin" auto-reply WOULD be possible if the code still did that
    const data = unwrap(await create(customer, { subject: "  Where is my order?  ", content: "Hello\r\nteam" }));
    assert.equal(data.replayed, false);

    const row = await conversationRow(data.conversationId);
    assert.equal(row.customerId, customer);
    assert.equal(row.status, "OPEN");
    assert.equal(row.subject, "Where is my order?", "the subject is trimmed");
    assert.equal(row.category, "ORDER");
    assert.equal(row.messageSeq, 1);
    assert.equal(row.lastCustomerSeq, 1);
    assert.equal(row.lastAdminSeq, 0);
    assert.equal(row.customerReadSeq, 0);
    assert.equal(row.adminReadSeq, 0);

    const messages = await ctx.prisma.supportMessage.findMany({ where: { conversationId: row.id }, orderBy: { seq: "asc" } });
    assert.equal(messages.length, 1, "exactly one message: the customer's own");
    assert.equal(messages[0].senderRole, "CUSTOMER");
    assert.equal(messages[0].senderId, customer, "authorship comes from the session");
    assert.equal(messages[0].content, "Hello\nteam", "CRLF is normalised to LF");
    assert.equal(messages[0].seq, 1);
    assert.equal(await ctx.prisma.supportMessage.count({ where: { conversationId: row.id, senderRole: "ADMIN" } }), 0);
  });

  it("links a related order only when it belongs to the customer", async () => {
    const customer = await ctx.makeUser("USER");
    const stranger = await ctx.makeUser("USER");
    const own = await ctx.makeOrder(customer);
    const foreign = await ctx.makeOrder(stranger);

    const data = unwrap(await create(customer, { relatedOrderId: own.id }));
    assert.equal((await conversationRow(data.conversationId)).relatedOrderId, own.id);

    const before = await ctx.prisma.supportConversation.count({ where: { customerId: customer } });
    const refused = await create(customer, { relatedOrderId: foreign.id });
    assert.equal(refused.ok, false);
    assert.equal(!refused.ok && refused.code, "ORDER_NOT_FOUND");
    assert.equal(await ctx.prisma.supportConversation.count({ where: { customerId: customer } }), before, "nothing is created for a foreign order");
    assert.equal(await ctx.prisma.supportConversation.count({ where: { relatedOrderId: foreign.id } }), 0);

    const options = await ctx.queries.listCustomerOrderOptions(ctx.prisma, customer);
    assert.deepEqual(options.map((option) => option.id), [own.id], "the selector only offers the customer's own orders");
    assert.deepEqual(Object.keys(options[0]).sort(), ["createdAt", "id", "orderNumber"], "no address, items or totals reach the selector");
  });

  it("rejects invalid input with field errors and stores nothing", async () => {
    const customer = await ctx.makeUser("USER");
    const cases: Array<[string, Record<string, unknown>, string, string]> = [
      ["blank subject", { subject: "   " }, "subject", "SUBJECT_REQUIRED"],
      ["short subject", { subject: "ab" }, "subject", "SUBJECT_TOO_SHORT"],
      ["long subject", { subject: "x".repeat(121) }, "subject", "SUBJECT_TOO_LONG"],
      ["blank message", { content: "  \n " }, "content", "MESSAGE_REQUIRED"],
      ["long message", { content: "x".repeat(2001) }, "content", "MESSAGE_TOO_LONG"],
      ["control character", { content: "bad\u0000text" }, "content", "INVALID_CHARACTERS"],
      ["unknown category", { category: "REFUND" }, "category", "INVALID_CATEGORY"],
      ["malformed order id", { relatedOrderId: "not-a-uuid" }, "relatedOrderId", "INVALID_ORDER"],
      ["malformed key", { idempotencyKey: "nope" }, "idempotencyKey", "INVALID_KEY"],
    ];
    for (const [label, over, field, code] of cases) {
      ctx.resetRateLimits(); // invalid attempts count against the create limit too (by design); this test is about validation, not limiting
      const result = await create(customer, over);
      assert.equal(result.ok, false, label);
      assert.equal(!result.ok && result.code, "VALIDATION", label);
      assert.equal(!result.ok && result.fieldErrors?.[field], code, label);
    }
    assert.equal(await ctx.prisma.supportConversation.count({ where: { customerId: customer } }), 0);
  });

  it("strips bidirectional override characters from stored text", async () => {
    const customer = await ctx.makeUser("USER");
    const data = unwrap(await create(customer, { content: "abc\u202Edef\u2066ghi" }));
    const message = await ctx.prisma.supportMessage.findFirstOrThrow({ where: { conversationId: data.conversationId } });
    assert.equal(message.content, "abcdefghi");
  });

  it("lists only the customer's own conversations, newest activity first, with stable keyset pagination", async () => {
    const customer = await ctx.makeUser("USER");
    const other = await ctx.makeUser("USER");
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const result = await ctx.service.createCustomerConversation(ctx.prisma, customer, { subject: `Topic ${i}`, category: "OTHER", relatedOrderId: null, content: `Message ${i}`, idempotencyKey: ctx.newKey() });
      ids.push(unwrap(result).conversationId);
    }
    const foreign = unwrap(await ctx.service.createCustomerConversation(ctx.prisma, other, { subject: "Not yours", category: "OTHER", relatedOrderId: null, content: "secret", idempotencyKey: ctx.newKey() })).conversationId;

    const seen: string[] = [];
    let cursor: string | null | undefined;
    let pages = 0;
    do {
      const page = await ctx.queries.listCustomerConversations(ctx.prisma, customer, { cursor, limit: 2 });
      assert.ok(page.items.length <= 2);
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor && pages < 10);
    assert.equal(pages, 3, "5 conversations at 2 per page are 3 pages");
    assert.equal(new Set(seen).size, 5, "no duplicates");
    assert.deepEqual([...seen].sort(), [...ids].sort(), "no skips");
    assert.equal(seen.includes(foreign), false, "another customer's conversation never appears");

    const everything = await ctx.queries.listCustomerConversations(ctx.prisma, customer, { limit: 50 });
    const times = everything.items.map((item) => item.lastMessageAt);
    assert.deepEqual([...times].sort().reverse(), times, "ordered by latest activity, newest first");
    const oversize = await ctx.queries.listCustomerConversations(ctx.prisma, customer, { limit: 10_000 });
    assert.ok(oversize.items.length <= 50, "the page size is capped");
    const garbage = await ctx.queries.listCustomerConversations(ctx.prisma, customer, { cursor: "%%%not-a-cursor", limit: 2 });
    assert.equal(garbage.items.length, 2, "a malformed cursor falls back to the first page");
  });

  it("shows a chronological timeline whose DTOs carry no identifiers or internals", async () => {
    const customer = await ctx.makeUser("USER");
    const admin = await ctx.makeUser("ADMIN", "Agent Smith");
    const { conversationId } = unwrap(await create(customer));
    unwrap(await adminReply(admin, conversationId, "Looking into it"));
    unwrap(await reply(customer, conversationId, "Thanks"));

    const detail = await ctx.queries.getCustomerConversation(ctx.prisma, customer, conversationId);
    assert.ok(detail);
    const window = await ctx.queries.listCustomerMessages(ctx.prisma, customer, conversationId);
    assert.deepEqual(window.messages.map((message) => message.seq), [1, 2, 3]);
    assert.deepEqual(window.messages.map((message) => message.senderRole), ["CUSTOMER", "ADMIN", "CUSTOMER"]);
    assert.equal(window.hasEarlier, false);
    for (const message of window.messages) assert.deepEqual(Object.keys(message).sort(), ["content", "createdAt", "id", "senderRole", "seq"]);

    const wire = JSON.stringify({ detail, window });
    assert.equal(wire.includes(admin), false, "the administrator's user id never reaches a customer");
    assert.equal(wire.includes("Agent Smith"), false, "nor the administrator's name");
    assert.equal(wire.includes(customer), false, "nor even the customer's own user id");
    assert.equal(wire.includes("@example.com"), false, "no email address");

    const earlier = await ctx.queries.listCustomerMessages(ctx.prisma, customer, conversationId, { beforeSeq: 3, limit: 1 });
    assert.deepEqual(earlier.messages.map((message) => message.seq), [2]);
    assert.equal(earlier.hasEarlier, true);
    const later = await ctx.queries.listCustomerMessages(ctx.prisma, customer, conversationId, { afterSeq: 1 });
    assert.deepEqual(later.messages.map((message) => message.seq), [2, 3]);
  });

  it("enforces the lifecycle: replies reopen RESOLVED conversations, CLOSED ones are never silently reopened", async () => {
    const customer = await ctx.makeUser("USER");
    const admin = await ctx.makeUser("ADMIN");
    const { conversationId } = unwrap(await create(customer));

    // OPEN -> admin reply -> WAITING_FOR_CUSTOMER -> customer reply -> OPEN
    assert.equal(unwrap(await adminReply(admin, conversationId)).status, "WAITING_FOR_CUSTOMER");
    assert.equal((await conversationRow(conversationId)).status, "WAITING_FOR_CUSTOMER");
    const answered = unwrap(await reply(customer, conversationId));
    assert.equal(answered.status, "OPEN");
    assert.equal(answered.reopened, false);

    // RESOLVED -> customer reply reopens
    unwrap(await setStatus(admin, conversationId, "RESOLVED"));
    const reopened = unwrap(await reply(customer, conversationId, "Actually it is still broken"));
    assert.equal(reopened.status, "OPEN");
    assert.equal(reopened.reopened, true);

    // CLOSED -> customer reply is refused and nothing changes
    unwrap(await setStatus(admin, conversationId, "CLOSED"));
    const messagesBefore = await ctx.prisma.supportMessage.count({ where: { conversationId } });
    const refused = await reply(customer, conversationId, "Hello? Anyone?");
    assert.equal(!refused.ok && refused.code, "CONVERSATION_CLOSED");
    assert.equal(await ctx.prisma.supportMessage.count({ where: { conversationId } }), messagesBefore);
    assert.equal((await conversationRow(conversationId)).status, "CLOSED", "a closed conversation stays closed");
    const detail = await ctx.queries.getCustomerConversation(ctx.prisma, customer, conversationId);
    assert.equal(detail?.canReply, false);
  });

  it("tracks unread with per-side cursors that only move forward and are untouched by sending", async () => {
    const customer = await ctx.makeUser("USER");
    const admin = await ctx.makeUser("ADMIN");
    const { conversationId } = unwrap(await create(customer));
    assert.equal((await ctx.queries.getCustomerConversation(ctx.prisma, customer, conversationId))?.unread, false, "the customer's own message is not unread for them");

    unwrap(await adminReply(admin, conversationId, "One"));
    unwrap(await reply(customer, conversationId, "Two"));
    unwrap(await adminReply(admin, conversationId, "Three")); // seq 4
    let row = await conversationRow(conversationId);
    assert.equal(row.customerReadSeq, 0, "sending messages never moves the read cursor");
    assert.equal(await ctx.queries.countCustomerUnreadConversations(ctx.prisma, customer), 1);
    assert.equal((await ctx.queries.listCustomerConversations(ctx.prisma, customer)).items[0].unread, true);

    unwrap(await ctx.as(customer, () => ctx.actions.markCustomerSupportReadAction({ conversationId, upToSeq: 2 })));
    row = await conversationRow(conversationId);
    assert.equal(row.customerReadSeq, 2);
    assert.equal(await ctx.queries.countCustomerUnreadConversations(ctx.prisma, customer), 1, "seq 4 is still unread");

    unwrap(await ctx.as(customer, () => ctx.actions.markCustomerSupportReadAction({ conversationId, upToSeq: 1 })));
    assert.equal((await conversationRow(conversationId)).customerReadSeq, 2, "the cursor never moves backwards");

    unwrap(await ctx.as(customer, () => ctx.actions.markCustomerSupportReadAction({ conversationId })));
    row = await conversationRow(conversationId);
    assert.equal(row.customerReadSeq, row.messageSeq, "reading everything stops at the last message");
    assert.equal(await ctx.queries.countCustomerUnreadConversations(ctx.prisma, customer), 0);
    assert.equal(row.adminReadSeq, 0, "the administrators' cursor is a separate counter");
    assert.equal(row.customerLastReadAt instanceof Date, true);
  });

  it("limits creations and messages per user, independently for each user", async () => {
    const heavy = await ctx.makeUser("USER");
    const light = await ctx.makeUser("USER");
    const results = [];
    for (let i = 0; i < 6; i += 1) results.push(await create(heavy));
    assert.deepEqual(results.map((r) => r.ok), [true, true, true, true, true, false]);
    const limited = results[5];
    assert.equal(!limited.ok && limited.code, "RATE_LIMITED");
    assert.equal(!limited.ok && limited.retryable, true);
    assert.equal(await ctx.prisma.supportConversation.count({ where: { customerId: heavy } }), 5, "the refused attempt stored nothing");
    assert.equal(unwrap(await create(light)).replayed, false, "another user is not affected");

    const { conversationId } = unwrap(await create(light, { subject: "Rate test" }));
    const sent: boolean[] = [];
    for (let i = 0; i < 11; i += 1) sent.push((await reply(light, conversationId, `Message ${i}`)).ok);
    assert.deepEqual(sent.filter(Boolean).length, 10, "10 messages per minute, the 11th is refused");
  });

  it("refuses every customer action without a signed-in user and stores nothing", async () => {
    const before = await ctx.prisma.supportConversation.count();
    const anonymous = await ctx.as(null, () => ctx.actions.createSupportConversationAction({ subject: "Hello there", category: "OTHER", relatedOrderId: "", content: "Hi", idempotencyKey: ctx.newKey() }));
    assert.equal(!anonymous.ok && anonymous.code, "FORBIDDEN");
    const reply2 = await ctx.as(null, () => ctx.actions.sendCustomerSupportMessageAction({ conversationId: ctx.newKey(), content: "Hi", idempotencyKey: ctx.newKey() }));
    assert.equal(!reply2.ok && reply2.code, "FORBIDDEN");
    const read = await ctx.as(null, () => ctx.actions.markCustomerSupportReadAction({ conversationId: ctx.newKey() }));
    assert.equal(!read.ok && read.code, "FORBIDDEN");
    assert.equal(await ctx.prisma.supportConversation.count(), before);
  });
});
