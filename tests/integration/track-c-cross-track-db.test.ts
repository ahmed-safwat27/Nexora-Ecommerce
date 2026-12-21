import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { after, before, describe, it } from "node:test";

import type { PrismaClient } from "../../lib/generated/prisma/client";

/**
 * Track C integration (Phase 9 + AI-2.1 Competition Preview): seams that neither track's own suite could cover because each track only saw its own models/modules.
 *   1. The generated client carries BOTH tracks' models on the merged `User`.
 *   2. Deleting a user: Track B conversation data and Track A notification data cascade; the pseudonymous AI usage/quota rows survive by design.
 *   3. Static import seams: Track A's `lib/notifications` / `lib/support` and Track B's `lib/intelligence` never import each other.
 *   4. Schema seam: no AI model has a relation to a Support model (or the reverse); AI storage is separate from human support storage.
 */
const databaseUrl = process.env.TEST_DATABASE_URL;
const ROOT = join(__dirname, "..", "..");

function walk(dir: string): string[] {
  return readdirSync(join(ROOT, dir)).flatMap((name) => {
    const rel = join(dir, name);
    return statSync(join(ROOT, rel)).isDirectory() ? walk(rel) : /\.(ts|tsx)$/.test(name) ? [rel] : [];
  });
}

describe("Track C: static seams between Track A notifications/payments and Track B intelligence", () => {
  it("lib/notifications and the notification routes/pages never import the Intelligence core", () => {
    const files = [...walk("lib/notifications"), ...walk("app/api").filter((f) => /notifications/.test(f)), ...walk("components").filter((f) => /notification/i.test(f))];
    assert.ok(files.length > 5, "found the Track A notification sources");
    for (const f of files) assert.ok(!/@\/lib\/intelligence|\.\.\/intelligence|components\/intelligence/.test(readFileSync(join(ROOT, f), "utf8")), `${relative(ROOT, join(ROOT, f))} must not import the Intelligence core`);
  });

  it("the Intelligence core imports no notification, server-action or payment-provider module (only the read-only payments feature flag)", () => {
    const files = [...walk("lib/intelligence"), ...walk("app/api/ai"), ...walk("components/intelligence")];
    const offenders: string[] = [];
    for (const f of files) {
      for (const m of readFileSync(join(ROOT, f), "utf8").matchAll(/(?:\bfrom\s+|\bimport\s+|\bimport\s*\(\s*|\brequire\s*\(\s*)["']([^"']+)["']/g)) {
        const spec = m[1];
        if (/lib\/notifications|lib\/actions|lib\/payments\/(providers|events|types)/.test(spec)) offenders.push(`${f}: ${spec}`);
        if (/@\/lib\/payments$/.test(spec) && f !== "lib/intelligence/runtime.ts") offenders.push(`${f}: ${spec}`);
      }
    }
    assert.deepEqual(offenders, []);
  });
});

describe("Track C: Phase 8 support and Track B intelligence stay separate (static)", () => {
  it("lib/support, the support routes/pages and components never import the Intelligence core, and the core imports only the public support-hours constant", () => {
    const supportFiles = [...walk("lib/support"), ...walk("app/api").filter((f) => /support/.test(f)), ...walk("components").filter((f) => /support/i.test(f)), ...walk("app").filter((f) => /support/i.test(f))];
    assert.ok(supportFiles.length > 5, "found the Phase 8 support sources");
    for (const f of supportFiles) assert.ok(!/@\/lib\/intelligence|\.\.\/intelligence|components\/intelligence/.test(readFileSync(join(ROOT, f), "utf8")), `${f} must not import the Intelligence core`);
    const offenders: string[] = [];
    for (const f of [...walk("lib/intelligence"), ...walk("app/api/ai"), ...walk("components/intelligence")]) {
      for (const m of readFileSync(join(ROOT, f), "utf8").matchAll(/(?:\bfrom\s+|\bimport\s+|\bimport\s*\(\s*|\brequire\s*\(\s*)["']([^"']+)["']/g)) {
        // The ONLY allowed edge is the public support-hours constant in lib/support.ts (policy topic "support_hours"):
        // never anything under lib/support/ (Phase 8 conversations/messages) and never a support component.
        if (/lib\/support\/|components\/support/.test(m[1]) || (/lib\/support$/.test(m[1]) && f !== "lib/intelligence/customer/policy.ts")) offenders.push(`${f}: ${m[1]}`);
      }
      assert.ok(!/\b(?:supportConversation|supportMessage)\b/.test(readFileSync(join(ROOT, f), "utf8")), `${f} must not touch support tables (no AI tool may read private support content)`);
    }
    assert.deepEqual(offenders, []);
  });

  it("no AI model has a relation to a Support model, or the reverse (schema.prisma)", () => {
    const schema = readFileSync(join(ROOT, "prisma/schema.prisma"), "utf8");
    const models = new Map([...schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)].map((m) => [m[1], m[2]]));
    for (const [name, body] of models) {
      if (name.startsWith("Ai")) assert.ok(!/\bSupport\w+/.test(body), `${name} must not reference a Support model`);
      if (name.startsWith("Support")) assert.ok(!/\bAi[A-Z]\w+/.test(body), `${name} must not reference an AI model`);
    }
    assert.ok(models.has("AiConversation") && models.has("SupportConversation"), "both models exist in the merged schema");
    const user = models.get("User")!;
    assert.match(user, /supportConversations\s+SupportConversation\[\]/, "Phase 9 plural support relation is preserved");
    assert.match(user, /aiConversations\s+AiConversation\[\]/);
  });
});

describe("Track C: merged Prisma schema, both tracks on one User (real database)", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, () => {
  let prisma: PrismaClient;
  let pool: { end: () => Promise<void> };
  const leftoverUsers: string[] = [];
  const suffix = randomUUID().slice(0, 8);

  before(async () => {
    const [{ Pool }, { PrismaPg }, { PrismaClient: Client }] = await Promise.all([import("pg"), import("@prisma/adapter-pg"), import("../../lib/generated/prisma/client")]);
    const connection = new Pool({ connectionString: databaseUrl, max: 4 });
    pool = connection;
    prisma = new Client({ adapter: new PrismaPg(connection) });
  });

  after(async () => {
    if (!prisma) return;
    await prisma.aiUsageRecord.deleteMany({ where: { userId: { in: leftoverUsers } } });
    await prisma.aiQuotaReservation.deleteMany({ where: { userId: { in: leftoverUsers } } });
    await prisma.user.deleteMany({ where: { id: { in: leftoverUsers } } });
    await prisma.$disconnect();
    await pool.end();
  });

  it("1. the generated client exposes Track A and Track B models side by side (incl. Phase 8 support)", () => {
    for (const model of ["aiConversation", "aiMessage", "aiUsageRecord", "aiQuotaReservation", "aiAnonSession", "aiAnonMessage", "notification", "notificationPreference", "paymentReconciliationCase", "paymentRefundRecord", "paymentRefundOperation", "supportConversation", "supportMessage"] as const) {
      assert.equal(typeof (prisma[model] as { findMany?: unknown }).findMany, "function", model);
    }
  });

  it("2. deleting a user cascades Track B conversations and Track A notifications; pseudonymous AI usage and quota rows survive by design", async () => {
    const user = await prisma.user.create({ data: { email: `trackc-${suffix}@example.com`, name: "Track C cascade", role: "ADMIN" } });
    leftoverUsers.push(user.id);

    const conversation = await prisma.aiConversation.create({ data: { assistant: "CUSTOMER", userId: user.id, expiresAt: new Date(Date.now() + 86_400_000), messageCount: 1, messages: { create: [{ seq: 1, role: "USER", content: "hello" }] } } });
    await prisma.aiUsageRecord.create({ data: { kind: "MODEL_CALL", assistant: "CUSTOMER", userId: user.id, conversationId: conversation.id, providerId: "fake", outcome: "SUCCESS", latencyMs: 1 } });
    await prisma.aiQuotaReservation.create({ data: { assistant: "CUSTOMER", userId: user.id } });
    await prisma.notificationPreference.create({ data: { userId: user.id, orderUpdates: false } });
    await prisma.notification.create({ data: { userId: user.id, audience: "ADMIN", type: "RECONCILIATION_REQUIRED", resourceType: "RECONCILIATION_CASE", resourceId: randomUUID(), dedupeKey: `trackc:${suffix}`, title: "t", message: "m" } });

    await prisma.user.delete({ where: { id: user.id } });

    assert.equal(await prisma.aiConversation.count({ where: { userId: user.id } }), 0, "AI conversations cascade with the owner");
    assert.equal(await prisma.aiMessage.count({ where: { conversationId: conversation.id } }), 0, "AI messages cascade with the conversation");
    assert.equal(await prisma.notification.count({ where: { userId: user.id } }), 0, "notifications cascade with the recipient");
    assert.equal(await prisma.notificationPreference.count({ where: { userId: user.id } }), 0, "notification preferences cascade with the owner");
    const usage = await prisma.aiUsageRecord.findMany({ where: { userId: user.id } });
    assert.equal(usage.length, 1, "usage accounting survives account deletion (no FK to User by design)");
    assert.equal(usage[0].conversationId, null, "usage row is detached from the deleted conversation (SET NULL)");
    assert.equal(await prisma.aiQuotaReservation.count({ where: { userId: user.id } }), 1, "the platform ceiling stays correct after account deletion");
  });
});
