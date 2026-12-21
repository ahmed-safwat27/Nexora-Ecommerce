-- Track B / AI-2: anonymous Customer AI sessions (additive).
--
-- WHY A MIGRATION IS REQUIRED (the current schema cannot safely support anonymous conversations)
--   "AiConversation"."userId" is NOT NULL and a foreign key to "User" with ON DELETE CASCADE. Every authenticated query, the ownership
--   rule (userId + assistant in every WHERE) and account-deletion cleanup rely on that. Making it nullable would need an
--   XOR ownership design across AiConversation/AiMessage/AiUsageRecord and would weaken the invariant that authenticated code
--   depends on. Instead anonymous visitors get SEPARATE tables, so anonymous and authenticated history cannot mix by construction.
--
-- WHAT THIS DOES
--   1. "AiAnonSession": one row per anonymous visitor. The raw session token lives ONLY in the visitor's HttpOnly cookie; this table
--      stores the SHA-256 hex digest ("tokenHash"). The row id is the quota identity (server-generated, never client-chosen).
--      A session has a fixed lifetime ("expiresAt", set by the application to createdAt + 24 h); it is NOT extended by activity.
--   2. "AiAnonMessage": the session's single conversation (text only, like "AiMessage"). ON DELETE CASCADE from the session.
--   3. "AiQuotaReservation"."anonymous": marks reservations made for an anonymous session so the platform can cap anonymous usage
--      separately (an abuser minting sessions cannot consume the capacity reserved for signed-in customers). DEFAULT false, so every
--      existing row (including the AI-1.1 backfill) keeps its meaning.
--
-- WHAT THIS DELIBERATELY DOES NOT DO
--   * No existing table is dropped or rewritten; no existing column, index, constraint or enum is altered. No Commerce table is touched.
--   * No foreign key from the anonymous tables to "User": an anonymous session is never linked to an account (no implicit merge on login).
--   * "AiQuotaReservation"."userId" keeps its meaning for authenticated rows; for anonymous rows it holds the session id (a random uuid
--     that cannot equal a user id in practice, and every per-user count also filters on "anonymous").
--
-- ORDERING: depends on "AiMessageRole" (20261205090000_ai_foundation) and "AiQuotaReservation" (20261206090000_ai_quota_reservations);
-- independent of every Track A migration.
--
-- ROLLBACK (forward-only policy; purely additive). After deploying the AI-1.1 application version:
--     DROP TABLE "AiAnonMessage";
--     DROP TABLE "AiAnonSession";
--     DROP INDEX "AiQuotaReservation_anonymous_reservedAt_idx";
--     ALTER TABLE "AiQuotaReservation" DROP COLUMN "anonymous";
--   Anonymous history is short-lived by design (24 h), so nothing durable is lost. AI-1.1 code ignores the new column.
--
-- BACKFILL: none needed. Existing reservations default to anonymous = false, which is correct (anonymous chat did not exist).

-- CreateTable
CREATE TABLE "AiAnonSession" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "tokenHash" CHAR(64) NOT NULL,
    "messageCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiAnonSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiAnonMessage" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sessionId" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "role" "AiMessageRole" NOT NULL,
    "content" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiAnonMessage_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "AiQuotaReservation" ADD COLUMN "anonymous" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE UNIQUE INDEX "AiAnonSession_tokenHash_key" ON "AiAnonSession"("tokenHash");

-- CreateIndex
CREATE INDEX "AiAnonSession_expiresAt_idx" ON "AiAnonSession"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "AiAnonMessage_sessionId_seq_key" ON "AiAnonMessage"("sessionId", "seq");

-- CreateIndex
CREATE INDEX "AiAnonMessage_sessionId_createdAt_idx" ON "AiAnonMessage"("sessionId", "createdAt");

-- CreateIndex
CREATE INDEX "AiQuotaReservation_anonymous_reservedAt_idx" ON "AiQuotaReservation"("anonymous", "reservedAt");

-- AddForeignKey
ALTER TABLE "AiAnonMessage" ADD CONSTRAINT "AiAnonMessage_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AiAnonSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CHECK constraints (not expressible in Prisma; listed in prisma/schema.prisma)
ALTER TABLE "AiAnonSession" ADD CONSTRAINT "AiAnonSession_tokenHash_check" CHECK ("tokenHash" ~ '^[0-9a-f]{64}$');
ALTER TABLE "AiAnonSession" ADD CONSTRAINT "AiAnonSession_messageCount_check" CHECK ("messageCount" >= 0);
ALTER TABLE "AiAnonSession" ADD CONSTRAINT "AiAnonSession_expiry_check" CHECK ("expiresAt" > "createdAt");
ALTER TABLE "AiAnonMessage" ADD CONSTRAINT "AiAnonMessage_seq_check" CHECK ("seq" >= 1);
ALTER TABLE "AiAnonMessage" ADD CONSTRAINT "AiAnonMessage_content_length_check" CHECK (char_length("content") BETWEEN 1 AND 10000);
