-- Phase 8: Customer <-> Admin support messaging.
--
-- One conversation per customer ("SupportConversation_customerId_key" is a
-- unique index, not just a lookup index) — a closed conversation is
-- reopened in place instead of creating a second row, so a customer never
-- ends up with more than one thread. Unread counters are denormalized onto
-- the conversation row and maintained by the application in the same
-- transaction as each message insert, so the admin conversation list and
-- customer badge never need an aggregate query over SupportMessage.
CREATE TYPE "SupportConversationStatus" AS ENUM ('OPEN', 'CLOSED');
CREATE TYPE "SupportSenderRole" AS ENUM ('CUSTOMER', 'ADMIN');

CREATE TABLE "SupportConversation" (
  "id"                  UUID NOT NULL DEFAULT gen_random_uuid(),
  "customerId"          UUID NOT NULL,
  "status"              "SupportConversationStatus" NOT NULL DEFAULT 'OPEN',
  "lastMessageAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastMessagePreview"  TEXT,
  "customerUnreadCount" INTEGER NOT NULL DEFAULT 0,
  "adminUnreadCount"    INTEGER NOT NULL DEFAULT 0,
  "createdAt"           TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"           TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SupportConversation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "SupportConversation_customerId_key" ON "SupportConversation"("customerId");

-- Admin conversation list: recent conversations, optionally filtered by status.
CREATE INDEX "SupportConversation_status_lastMessageAt_idx" ON "SupportConversation"("status", "lastMessageAt");

-- Admin "needs reply" view: unread-first ordering.
CREATE INDEX "SupportConversation_adminUnreadCount_lastMessageAt_idx" ON "SupportConversation"("adminUnreadCount", "lastMessageAt");

ALTER TABLE "SupportConversation" ADD CONSTRAINT "SupportConversation_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "SupportMessage" (
  "id"             UUID NOT NULL DEFAULT gen_random_uuid(),
  "conversationId" UUID NOT NULL,
  "senderId"       UUID NOT NULL,
  "senderRole"     "SupportSenderRole" NOT NULL,
  "content"        VARCHAR(2000) NOT NULL,
  "readAt"         TIMESTAMP(3),
  "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SupportMessage_pkey" PRIMARY KEY ("id")
);

-- Conversation timeline, newest/oldest paging.
CREATE INDEX "SupportMessage_conversationId_createdAt_idx" ON "SupportMessage"("conversationId", "createdAt");

-- Unread-by-recipient lookups scoped to one conversation and one sender side.
CREATE INDEX "SupportMessage_conversationId_senderRole_readAt_idx" ON "SupportMessage"("conversationId", "senderRole", "readAt");

ALTER TABLE "SupportMessage" ADD CONSTRAINT "SupportMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "SupportConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SupportMessage" ADD CONSTRAINT "SupportMessage_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
