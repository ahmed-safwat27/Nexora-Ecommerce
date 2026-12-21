-- Track B / AI-1: Intelligence Core foundation (conversation, message and usage storage).
--
-- WHAT THIS DOES
--   1. Creates four enums and three tables: "AiConversation", "AiMessage", "AiUsageRecord".
--   2. Adds CHECK constraints that Prisma cannot express (listed in prisma/schema.prisma; every later
--      migration must keep them).
--
-- WHAT THIS DELIBERATELY DOES NOT DO
--   * It does not alter, drop or rewrite any existing table, column, index, constraint or enum. The only
--     link to existing data is "AiConversation"."userId" -> "User"("id") ON DELETE CASCADE, a foreign key
--     defined on the NEW table (no column was added to "User").
--   * It does not touch "SupportConversation" / "SupportMessage": AI threads and human support threads are
--     separate stores (ADR-AI-008).
--   * It does not store prompts, tool arguments or tool results ("AiUsageRecord" has metadata only).
--
-- ROLLBACK (forward-only policy; purely additive)
--   After deploying the previous application version:
--     DROP TABLE "AiUsageRecord"; DROP TABLE "AiMessage"; DROP TABLE "AiConversation";
--     DROP TYPE "AiCallOutcome"; DROP TYPE "AiUsageKind"; DROP TYPE "AiMessageRole"; DROP TYPE "AiAssistant";
--   This discards all AI conversation history and usage records.
--
-- MERGE NOTE (Track A + Track B): this migration is independent of every Track A migration. If Track A adds
-- migrations whose timestamps sort AFTER this one, nothing needs to change. If any sorts BEFORE it, that is
-- also safe as long as neither side has been applied to a shared database yet (docs/track-b-parallel-execution.md).

-- CreateEnum
CREATE TYPE "AiAssistant" AS ENUM ('CUSTOMER', 'ADMIN');

-- CreateEnum
CREATE TYPE "AiMessageRole" AS ENUM ('USER', 'ASSISTANT');

-- CreateEnum
CREATE TYPE "AiUsageKind" AS ENUM ('MODEL_CALL', 'TOOL_CALL');

-- CreateEnum
CREATE TYPE "AiCallOutcome" AS ENUM ('SUCCESS', 'PROVIDER_ERROR', 'PROVIDER_TIMEOUT', 'TOOL_REJECTED', 'TOOL_ERROR');

-- CreateTable
CREATE TABLE "AiConversation" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "assistant" "AiAssistant" NOT NULL,
    "userId" UUID NOT NULL,
    "title" VARCHAR(120),
    "messageCount" INTEGER NOT NULL DEFAULT 0,
    "lastMessageAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiConversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiMessage" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "conversationId" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "role" "AiMessageRole" NOT NULL,
    "content" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiUsageRecord" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "kind" "AiUsageKind" NOT NULL,
    "assistant" "AiAssistant" NOT NULL,
    "userId" UUID NOT NULL,
    "conversationId" UUID,
    "providerId" VARCHAR(40) NOT NULL,
    "modelProfile" VARCHAR(100),
    "toolName" VARCHAR(64),
    "outcome" "AiCallOutcome" NOT NULL,
    "errorCode" VARCHAR(64),
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "estimatedCostMicros" INTEGER,
    "latencyMs" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiUsageRecord_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AiConversation_userId_assistant_lastMessageAt_idx" ON "AiConversation"("userId", "assistant", "lastMessageAt");

-- CreateIndex
CREATE INDEX "AiConversation_expiresAt_idx" ON "AiConversation"("expiresAt");

-- CreateIndex
CREATE INDEX "AiMessage_conversationId_createdAt_idx" ON "AiMessage"("conversationId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "AiMessage_conversationId_seq_key" ON "AiMessage"("conversationId", "seq");

-- CreateIndex
CREATE INDEX "AiUsageRecord_userId_createdAt_idx" ON "AiUsageRecord"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "AiUsageRecord_createdAt_idx" ON "AiUsageRecord"("createdAt");

-- CreateIndex
CREATE INDEX "AiUsageRecord_conversationId_idx" ON "AiUsageRecord"("conversationId");

-- AddForeignKey
ALTER TABLE "AiConversation" ADD CONSTRAINT "AiConversation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiMessage" ADD CONSTRAINT "AiMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "AiConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiUsageRecord" ADD CONSTRAINT "AiUsageRecord_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "AiConversation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Database-level integrity that Prisma cannot express (preserve in every later migration).
ALTER TABLE "AiConversation" ADD CONSTRAINT "AiConversation_messageCount_check" CHECK ("messageCount" >= 0);
ALTER TABLE "AiConversation" ADD CONSTRAINT "AiConversation_expiry_check" CHECK ("expiresAt" >= "createdAt");
ALTER TABLE "AiMessage" ADD CONSTRAINT "AiMessage_seq_check" CHECK ("seq" >= 1);
ALTER TABLE "AiMessage" ADD CONSTRAINT "AiMessage_content_length_check" CHECK (char_length("content") BETWEEN 1 AND 10000);
ALTER TABLE "AiUsageRecord" ADD CONSTRAINT "AiUsageRecord_nonnegative_check" CHECK (
  "latencyMs" >= 0
  AND ("inputTokens" IS NULL OR "inputTokens" >= 0)
  AND ("outputTokens" IS NULL OR "outputTokens" >= 0)
  AND ("estimatedCostMicros" IS NULL OR "estimatedCostMicros" >= 0)
);
