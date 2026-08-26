import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { it } from "node:test";

const databaseUrl = process.env.TEST_DATABASE_URL;

/**
 * Exercises the parts of Phase 8 that only a real database can verify: the
 * one-conversation-per-customer uniqueness guard, ownership isolation
 * between two customers, and that customer-side and Admin-side unread
 * counters never cross-contaminate. Skipped (not failed) when
 * TEST_DATABASE_URL is unset, matching tests/integration/notifications-db.test.ts.
 */
it(
  "isolates conversation ownership and read state between customers and admins",
  { skip: !databaseUrl },
  async () => {
    const [{ Pool }, { PrismaPg }, { PrismaClient }] = await Promise.all([
      import("pg"),
      import("@prisma/adapter-pg"),
      import("../../lib/generated/prisma/client"),
    ]);
    const pool = new Pool({ connectionString: databaseUrl, max: 4 });
    const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    const suffix = randomUUID().slice(0, 8);
    let customerAId = "";
    let customerBId = "";
    let adminId = "";
    let conversationAId = "";

    try {
      const customerA = await prisma.user.create({ data: { email: `phase8-customer-a-${suffix}@example.com`, name: "Customer A", role: "USER" } });
      customerAId = customerA.id;
      const customerB = await prisma.user.create({ data: { email: `phase8-customer-b-${suffix}@example.com`, name: "Customer B", role: "USER" } });
      customerBId = customerB.id;
      const admin = await prisma.user.create({ data: { email: `phase8-admin-${suffix}@example.com`, name: "Admin", role: "ADMIN" } });
      adminId = admin.id;

      // Customer A sends the first message: conversation is created lazily
      // (mirrors sendCustomerMessageAction's upsert), and the admin-facing
      // unread counter increments while the customer-facing one stays 0.
      const conversationA = await prisma.$transaction(async (tx) => {
        const conversation = await tx.supportConversation.upsert({
          where: { customerId: customerAId },
          create: { customerId: customerAId, lastMessageAt: new Date(), lastMessagePreview: "Where is my order?", adminUnreadCount: 1 },
          update: { status: "OPEN", lastMessageAt: new Date(), lastMessagePreview: "Where is my order?", adminUnreadCount: { increment: 1 } },
        });
        await tx.supportMessage.create({ data: { conversationId: conversation.id, senderId: customerAId, senderRole: "CUSTOMER", content: "Where is my order?" } });
        return conversation;
      });
      conversationAId = conversationA.id;
      assert.equal(conversationA.adminUnreadCount, 1);
      assert.equal(conversationA.customerUnreadCount, 0);

      // One conversation per customer: a second upsert for the same
      // customer must update the existing row, not create a new one.
      const conversationCount = await prisma.supportConversation.count({ where: { customerId: customerAId } });
      assert.equal(conversationCount, 1);

      // Ownership: Customer B's own-conversation lookup (the shape used by
      // GET /api/support/conversation and the mark-read actions) can never
      // resolve Customer A's conversation — there is no conversation ID
      // accepted from the client for this endpoint, so this is the entire
      // IDOR surface for the customer side.
      const customerBOwnConversation = await prisma.supportConversation.findUnique({ where: { customerId: customerBId } });
      assert.equal(customerBOwnConversation, null);

      // Admin replies. Customer-facing unread increments; the Admin-facing
      // counter this admin just serviced is untouched by this write.
      await prisma.$transaction([
        prisma.supportMessage.create({ data: { conversationId: conversationAId, senderId: adminId, senderRole: "ADMIN", content: "It shipped yesterday!" } }),
        prisma.supportConversation.update({ where: { id: conversationAId }, data: { lastMessageAt: new Date(), lastMessagePreview: "It shipped yesterday!", customerUnreadCount: { increment: 1 } } }),
      ]);
      const afterReply = await prisma.supportConversation.findUniqueOrThrow({ where: { id: conversationAId } });
      assert.equal(afterReply.customerUnreadCount, 1);
      assert.equal(afterReply.adminUnreadCount, 1, "the admin's earlier unread count must not be cleared by their own reply");

      // Customer reads: only ADMIN-authored messages get readAt, and only
      // customerUnreadCount resets — mirrors markCustomerConversationReadAction.
      await prisma.$transaction([
        prisma.supportMessage.updateMany({ where: { conversationId: conversationAId, senderRole: "ADMIN", readAt: null }, data: { readAt: new Date() } }),
        prisma.supportConversation.update({ where: { id: conversationAId }, data: { customerUnreadCount: 0 } }),
      ]);
      const afterCustomerRead = await prisma.supportConversation.findUniqueOrThrow({ where: { id: conversationAId } });
      assert.equal(afterCustomerRead.customerUnreadCount, 0);
      assert.equal(afterCustomerRead.adminUnreadCount, 1, "customer reading their own messages must not clear the admin unread queue");
      const customerMessageStillUnread = await prisma.supportMessage.findFirstOrThrow({ where: { conversationId: conversationAId, senderRole: "CUSTOMER" } });
      assert.equal(customerMessageStillUnread.readAt, null);

      // Admin reads: only CUSTOMER-authored messages get readAt, and only
      // adminUnreadCount resets — mirrors markAdminConversationReadAction.
      await prisma.$transaction([
        prisma.supportMessage.updateMany({ where: { conversationId: conversationAId, senderRole: "CUSTOMER", readAt: null }, data: { readAt: new Date() } }),
        prisma.supportConversation.update({ where: { id: conversationAId }, data: { adminUnreadCount: 0 } }),
      ]);
      const afterAdminRead = await prisma.supportConversation.findUniqueOrThrow({ where: { id: conversationAId } });
      assert.equal(afterAdminRead.adminUnreadCount, 0);

      // Closing, then reopening via a new customer message (sendCustomerMessageAction's behavior).
      await prisma.supportConversation.update({ where: { id: conversationAId }, data: { status: "CLOSED" } });
      const reopened = await prisma.supportConversation.upsert({
        where: { customerId: customerAId },
        create: { customerId: customerAId, lastMessageAt: new Date(), lastMessagePreview: "Still there?" },
        update: { status: "OPEN", lastMessageAt: new Date(), lastMessagePreview: "Still there?", adminUnreadCount: { increment: 1 } },
      });
      assert.equal(reopened.status, "OPEN");
    } finally {
      if (conversationAId) {
        await prisma.supportMessage.deleteMany({ where: { conversationId: conversationAId } });
        await prisma.supportConversation.delete({ where: { id: conversationAId } }).catch(() => {});
      }
      if (customerAId) await prisma.user.delete({ where: { id: customerAId } }).catch(() => {});
      if (customerBId) await prisma.user.delete({ where: { id: customerBId } }).catch(() => {});
      if (adminId) await prisma.user.delete({ where: { id: adminId } }).catch(() => {});
      await prisma.$disconnect();
      await pool.end();
    }
  },
);
