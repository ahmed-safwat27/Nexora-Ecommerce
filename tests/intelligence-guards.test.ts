import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, it } from "node:test";

/**
 * Track B / AI-1 structural guards: rules that are about what the code is allowed to contain, not about how it
 * behaves. They keep the foundation honest as later AI phases and Track A merges land.
 */

const ROOT = join(__dirname, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

function walk(dir: string, filter: (path: string) => boolean = () => true): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(ROOT, dir))) {
    const rel = join(dir, entry);
    const full = join(ROOT, rel);
    if (statSync(full).isDirectory()) out.push(...walk(rel, filter));
    else if (filter(rel)) out.push(rel);
  }
  return out;
}

const INTELLIGENCE_FILES = walk("lib/intelligence", (p) => p.endsWith(".ts"));
const TOOL_FILES = INTELLIGENCE_FILES.filter((p) => /lib\/intelligence\/(tools|customer|admin)\//.test(p));

// SHA-256 of every migration that existed in the Phase 4F baseline. An applied migration must never be edited.
const BASELINE_MIGRATIONS: Record<string, string> = {
  "20260803201036_init": "211046bad59f9da259be82a18a4db15b1f235275b26756e855564b5a9524bee4",
  "20260806125148_add_user_based_tables": "33974ae0ef625d7388a67367260ab140bb2169fb5a5b72c8ac9b9a1c35aa5c41",
  "20260810100309_add_cart": "80d9c7d8579fac02c474079afe9e0f88149cf6b77de3b1d551b1a499f95afc75",
  "20260814214100_cart_identity_constraints": "647621de138092bf06ba06fbbda196efa46bac692032ad02c6a5e98e9bc8a71d",
  "20260814223000_add_orders": "57b7559ed33aea5f199293264288df0ca7ab3e21d4402f9650677b5d6fbced7f",
  "20260815111500_add_cart_version": "f123d4716a3f4b0f10821d79d8f4636fc89ed3b6169357df7e1c027ce0da8c7d",
  "20260815153000_catalog_variants_inventory": "cd2aeef9176918cbd74b81bb9bbf889f939f82669a5699914bff82b2b6efce7e",
  "20260815183000_commerce_engine": "c4653beb34924866ca72ff79769ac17d0a1dd52b021faece5846dbdad3e7c83f",
  "20260815193000_admin_inventory_paymob": "5ab889f938fd591ddbc2a206dfa838cfc4beb8114272ed7871d7d9e4469ef2c4",
  "20260815203000_production_integrity_constraints": "7d0b715a749b4e0a6dc0eaaf408ff98776bff5b5720f9c28f7b31b853097eaf2",
  "20260816090000_catalog_visibility_and_sort_price": "d05aaae4bd811f00fdb140601236cf7caf2798bc3cef271d6b72fcabf08bd4f6",
  "20260819090000_add_notifications": "5e7158e8c7f24c6b5439b190639ba2ef85c303363317428901ddf5d90ea5c16b",
  "20260822120000_add_support_messaging": "ae69cd536702d3a2ec117b3db67fac4bf11a596e6dcbc86ea403b1a49ccca568",
  "20260823190000_payment_single_collection_guard": "4c8f19f5f86c7bb3c8bb3e7cc0937a317740630892d8ae3ef6f085d8d5bac9ba",
  "20261024090000_inventory_reason_sale": "48528c5e320d4edd3dd67accd523d8c6ea113608f627d5845dfba43422e7c385",
  "20261128090000_add_address_book": "b49633dd409d663be79432b091ef5356fe841833b6d9570f2bf1c7258a5d842d",
};

describe("Track B guards: the model never reaches the database", () => {
  it("tool modules contain no Prisma client, raw SQL or database import", () => {
    assert.ok(TOOL_FILES.length >= 5);
    for (const file of TOOL_FILES) {
      const source = read(file);
      assert.ok(!/@\/lib\/prisma|@prisma\/|generated\/prisma|\$queryRaw|\$executeRaw|queryRawUnsafe|\bPrismaClient\b/.test(source), `${file} must not touch the database directly`);
    }
  });

  it("raw SQL exists ONLY in the dedicated quota service, and only as the two parameterless tagged-template statements", () => {
    const code = (file: string) => read(file).replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    for (const file of INTELLIGENCE_FILES) {
      if (file.endsWith("lib/intelligence/quota.ts")) continue;
      assert.ok(!/\$queryRaw|\$executeRaw|queryRawUnsafe|executeRawUnsafe/.test(code(file)), `${file} must not use raw SQL`);
    }
    const quota = code("lib/intelligence/quota.ts");
    assert.ok(!/Unsafe/.test(quota));
    // AI-2 deliberately extends the AI-1.1 allow-list to EXACTLY these six parameterless statements, all in quota.ts:
    // the authenticated reservation (AI-1.1, unchanged), the anonymous reservation (same lock), and the anonymous-session cap lock.
    const quotaLock = "$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended('nexora:ai:quota', 0))::text AS locked`";
    const sessionLock = "$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended('nexora:ai:anon-session', 0))::text AS locked`";
    const timeout = "$executeRaw`SET LOCAL lock_timeout = '4s'`";
    assert.deepEqual(quota.match(/\$(?:queryRaw|executeRaw)`[^`]*`/g), [timeout, quotaLock, timeout, quotaLock, timeout, sessionLock]);
    assert.ok(!/\$\{/.test(quota.match(/\$(?:queryRaw|executeRaw)`[^`]*`/g)!.join("")), "no interpolation in raw SQL");
  });

  it("provider adapters and the fake provider import no database or application module", () => {
    for (const file of INTELLIGENCE_FILES.filter((p) => p.includes("/provider/"))) {
      assert.ok(!/@\/lib\/prisma|@\/auth|generated\/prisma/.test(read(file)), file);
    }
  });

  it("every tool is read-only and registered for one assistant", () => {
    for (const file of TOOL_FILES.filter((p) => p.endsWith("tools.ts") && !p.includes("/tools/"))) {
      const source = read(file);
      assert.ok(/effect: "read"/.test(source), file);
      assert.ok(!/effect: "(write|draft)"/.test(source), file);
    }
    assert.ok(!/assistant: "admin"/.test(read("lib/intelligence/customer/tools.ts")));
    assert.ok(!/assistant: "customer"/.test(read("lib/intelligence/admin/tools.ts")));
  });
});

describe("Track B guards: secrets, server-only and client boundaries", () => {
  it("only config.server.ts reads process.env inside the core", () => {
    for (const file of INTELLIGENCE_FILES) {
      if (file.endsWith("config.server.ts")) continue;
      const code = read(file).replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      assert.ok(!/process\.env/.test(code), `${file} must not read process.env`);
    }
  });

  it("the composition root and the env binding are server-only", () => {
    assert.match(read("lib/intelligence/runtime.ts"), /^import "server-only";/);
    assert.match(read("lib/intelligence/config.server.ts"), /^import "server-only";/);
  });

  it("the chat component is a client component that imports only a TYPE from the core and never renders HTML", () => {
    const source = read("components/intelligence/chat-panel.tsx");
    assert.match(source, /^"use client";/);
    const coreImports = source.match(/from "@\/lib\/intelligence\/[^"]+"/g) ?? [];
    assert.deepEqual(coreImports, ['from "@/lib/intelligence/ui-strings"']);
    assert.match(source, /import type \{ ChatStrings \} from "@\/lib\/intelligence\/ui-strings"/);
    assert.ok(!/dangerouslySetInnerHTML|innerHTML/.test(source));
    assert.ok(!/role|userId|permissions/.test(source.slice(source.indexOf("body: JSON.stringify"), source.indexOf("body: JSON.stringify") + 120)), "the request body carries no identity fields");
  });

  it("no client component imports a server-only Intelligence module", () => {
    for (const file of walk("components", (p) => p.endsWith(".tsx"))) {
      const source = read(file);
      if (!source.startsWith('"use client"')) continue;
      assert.ok(!/@\/lib\/intelligence\/(runtime|config\.server|orchestrator|conversations|http|principal|usage)/.test(source), file);
    }
  });

  it("no .env file or secret-looking literal is part of the AI sources", () => {
    for (const file of [...INTELLIGENCE_FILES, "components/intelligence/chat-panel.tsx", "scripts/ai-purge-expired.ts"]) {
      assert.ok(!/sk-[A-Za-z0-9]{16,}|api[_-]?key\s*[:=]\s*["'][A-Za-z0-9]/i.test(read(file)), file);
    }
  });

  it("introduces no AI SDK, shared-store client or vector database dependency", () => {
    const pkg = JSON.parse(read("package.json")) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
    const names = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    const banned = /^(openai|@anthropic-ai\/.+|@google\/(generative-ai|genai)|@google-cloud\/vertexai|@mistralai\/.+|cohere-ai|ai|@ai-sdk\/.+|langchain|@langchain\/.+|llamaindex|redis|ioredis|@upstash\/.+|@pinecone-database\/.+|chromadb|weaviate-client|pgvector|@qdrant\/.+)$/;
    assert.deepEqual(names.filter((name) => banned.test(name)), []);
  });
});

describe("Track B guards: routes and pages", () => {
  it("API routes only delegate to the HTTP layer (no data access or auth logic of their own)", () => {
    const routes = walk("app/api/ai", (p) => p.endsWith("route.ts"));
    // AI-1 shipped 3 routes; AI-2 adds exactly two anonymous routes. Naming them means an extra route fails this test.
    assert.deepEqual(routes.map((r) => r.replace(/\\/g, "/")).sort(), [
      "app/api/ai/[assistant]/chat/route.ts",
      "app/api/ai/[assistant]/conversations/[id]/route.ts",
      "app/api/ai/[assistant]/conversations/route.ts",
      "app/api/ai/public/chat/route.ts",
      "app/api/ai/public/session/route.ts",
    ]);
    for (const file of routes) {
      const source = read(file);
      assert.ok(!/prisma|auth\(|process\.env/.test(source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")), file);
      assert.match(source, /export const runtime = "nodejs"/);
    }
  });

  it("both pages 404 on the feature flag BEFORE any other work, and the admin page calls requireAdminPage", () => {
    const customer = read("app/(root)/account/assistant/page.tsx");
    const admin = read("app/(root)/admin/assistant/page.tsx");
    assert.ok(customer.indexOf("isSurfaceEnabled") < customer.indexOf("auth()"));
    assert.match(customer, /notFound\(\)/);
    assert.ok(admin.indexOf("isSurfaceEnabled") < admin.indexOf("requireAdminPage()"));
    assert.match(admin, /await requireAdminPage\(\)/);
  });

  it("AI-2 migration is additive, touches only AI tables, and sorts after every earlier migration", () => {
    const sql = read("prisma/migrations/20261213090000_ai_anonymous_sessions/migration.sql").replace(/^--.*$/gm, "");
    for (const forbidden of [/\bDROP\b/i, /\bTRUNCATE\b/i, /(?<!ON\s)\bDELETE\b/i, /(?<!ON\s)\bUPDATE\b/i, /\bRENAME\b/i, /\bALTER\s+COLUMN\b/i, /\bALTER\s+TYPE\b/i, /\bINSERT\b/i]) {
      assert.ok(!forbidden.test(sql), `forbidden statement: ${forbidden}`);
    }
    const touched = new Set([...sql.matchAll(/(?:CREATE TABLE|ALTER TABLE|CREATE (?:UNIQUE )?INDEX "[^"]+" ON)\s+"([A-Za-z]+)"/g)].map((m) => m[1]));
    assert.deepEqual([...touched].sort(), ["AiAnonMessage", "AiAnonSession", "AiQuotaReservation"]);
    assert.ok(/ADD COLUMN "anonymous" BOOLEAN NOT NULL DEFAULT false/.test(sql), "existing reservations keep their meaning (default false)");
    assert.ok(!/REFERENCES "User"/.test(sql), "an anonymous session is never linked to an account");
    // Track C integration: Track A's Phase 6-8 migrations (added independently of Track B) are listed explicitly, so "newest among
    // those present at AI-2" still holds exactly: AI-2 must sort after every migration that existed when it was written.
    const TRACK_A_LATER_MIGRATIONS = [
      "20261213090000_payment_reconciliation_and_refunds",
      "20261215090000_refund_recording_operations",
      "20261215091000_reconciliation_note_checks",
      "20261216090000_notification_types",
      "20261216091000_notification_infrastructure",
      "20261217090000_support_types",
      "20261217091000_support_customer_conversations",
    ];
    const names = readdirSync(join(ROOT, "prisma/migrations"), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).filter((n) => !TRACK_A_LATER_MIGRATIONS.includes(n)).sort();
    assert.equal(names[names.length - 1], "20261213090000_ai_anonymous_sessions", "sorts after every migration present at AI-2");
    assert.ok(names.indexOf("20261213090000_ai_anonymous_sessions") > names.indexOf("20261206090000_ai_quota_reservations"));
    // Earlier AI migrations are byte-for-byte what AI-1.1 shipped (never edited): their content is pinned by the AI-1.1 guards above.
  });

  it("AI-2: the anonymous page 404s on its flag BEFORE any auth or data work, and the customer UI is a safe client component", () => {
    const anonymous = read("app/(root)/assistant/page.tsx");
    assert.ok(anonymous.indexOf("isAnonymousEnabled") < anonymous.indexOf("auth()"));
    assert.ok(anonymous.indexOf("isAnonymousEnabled") < anonymous.indexOf("resolveUiContext("));
    assert.match(anonymous, /notFound\(\)/);

    const source = read("components/intelligence/customer-assistant.tsx");
    assert.match(source, /^"use client";/);
    // only a TYPE comes from the core, and nothing identity-like is ever put in a request body
    assert.deepEqual(source.match(/from "@\/lib\/intelligence\/[^"]+"/g) ?? [], ['from "@/lib/intelligence/ui-strings"']);
    assert.match(source, /import type \{ CustomerStrings \} from "@\/lib\/intelligence\/ui-strings"/);
    assert.ok(!/dangerouslySetInnerHTML|innerHTML/.test(source));
    const bodyBuilder = source.slice(source.indexOf("const body: Record<string, unknown>"), source.indexOf("const response = await fetch(chatUrl"));
    assert.ok(!/userId|role|permissions|assistant:/.test(bodyBuilder), "the request body carries no identity fields");
    assert.ok(/context = \{ type: context\.type, slug: context\.slug \}/.test(bodyBuilder.replace(/\s+/g, " ")) || bodyBuilder.includes("{ type: context.type, slug: context.slug }"), "only {type, slug} of the page is sent, never labels, prices or text");
    // No floating-point money arithmetic in the UI (display formatting uses integer division/remainder only)
    assert.ok(!/toFixed|parseFloat|Number\(.*price/i.test(source));
    // links come from the server's references (or the validated context), never from model text
    assert.ok(!/href=\{line\./.test(source));
  });

  it("no navigation links to the assistant pages exist (the surface is not advertised)", () => {
    for (const file of ["components/admin/admin-nav.tsx", "app/(root)/account/layout.tsx", "components/shared/header/menu.tsx", "components/footer.tsx", "app/(root)/product/[slug]/page.tsx"]) {
      assert.ok(!/\/assistant/.test(read(file)), file);
    }
  });

  it("the public-path allow-list admits exactly the three approved anonymous AI paths, as exact matches, and nothing else AI-related", () => {
    // Track C integration: was "no AI path appears in lib/auth-utils.ts" (true before the Track A Public AI Routes checkpoint).
    // The intent (the AI allow-list can't be widened silently) is kept, and made stricter: the AI mentions must be exactly these.
    const authUtils = read("lib/auth-utils.ts").replace(/^\s*\/\/.*$/gm, "");
    const aiLines = authUtils.split("\n").filter((l) => /\/api\/ai|assistant/.test(l)).map((l) => l.trim());
    assert.deepEqual(aiLines, [
      'pathname === "/assistant" ||',
      'pathname === "/api/ai/public/chat" ||',
      'pathname === "/api/ai/public/session" ||',
    ]);
    assert.ok(!/startsWith\("\/(?:api\/ai|assistant)/.test(authUtils), "no prefix match for AI paths");
  });
});

describe("Track B guards: Commerce isolation", () => {
  it("no Commerce, payment, cart, address, auth or support module imports the Intelligence core", () => {
    const commerceFiles = [
      ...walk("lib/commerce"),
      ...walk("lib/payments"),
      ...walk("lib/addresses"),
      ...walk("lib/checkout"),
      "lib/actions/order.actions.ts",
      "lib/actions/cart.actions.ts",
      "lib/actions/address.actions.ts",
      "lib/actions/support.actions.ts",
      "lib/actions/admin.actions.ts",
      "lib/cart-core.ts",
      "lib/support.ts",
      "lib/admin/inventory.ts",
      "auth.ts",
    ];
    for (const file of commerceFiles) assert.ok(!/intelligence/i.test(read(file)), `${file} must not depend on Nexora Intelligence`);
  });

  it("AI storage is never mixed with human support storage", () => {
    for (const file of INTELLIGENCE_FILES) assert.ok(!/supportConversation|supportMessage|SupportConversation|SupportMessage/.test(read(file)), file);
  });

  it("lib/env.ts was not changed by Track B (AI configuration lives in lib/intelligence/config.ts)", () => {
    assert.ok(!/NEXORA_AI/.test(read("lib/env.ts")));
    assert.ok(!/NEXORA_AI/.test(read("lib/rate-limit.ts")));
  });
});

describe("Track B guards: database changes are additive and old migrations are immutable", () => {
  it("every Phase 4F migration is byte-identical (checksum pinned)", () => {
    for (const [name, expected] of Object.entries(BASELINE_MIGRATIONS)) {
      const actual = createHash("sha256").update(readFileSync(join(ROOT, "prisma/migrations", name, "migration.sql"))).digest("hex");
      assert.equal(actual, expected, `${name} was modified`);
    }
  });

  it("the AI-1 migration (applied by the AI-1 checkpoint) is byte-identical: AI-1.1 changed the schema only through a NEW migration", () => {
    const actual = createHash("sha256").update(readFileSync(join(ROOT, "prisma/migrations/20261205090000_ai_foundation/migration.sql"))).digest("hex");
    assert.equal(actual, "12440992259458b6e271ef949974f2248acca5d6a22820def30ed655645901ee");
  });

  it("the AI migration only creates AI objects: no DROP, no change to any non-AI table", () => {
    const sql = read("prisma/migrations/20261205090000_ai_foundation/migration.sql").replace(/^--.*$/gm, "");
    assert.ok(!/\bDROP\b|\bTRUNCATE\b|\bDELETE FROM\b|\bUPDATE "|\bRENAME\b|\bINSERT\b/i.test(sql));
    for (const match of sql.matchAll(/ALTER TABLE "(\w+)"/g)) assert.match(match[1], /^Ai/, `ALTER on ${match[1]}`);
    for (const match of sql.matchAll(/CREATE TABLE "(\w+)"/g)) assert.match(match[1], /^Ai/);
    for (const match of sql.matchAll(/CREATE (?:UNIQUE )?INDEX "[^"]+" ON "(\w+)"/g)) assert.match(match[1], /^Ai/);
    for (const match of sql.matchAll(/CREATE TYPE "(\w+)"/g)) assert.match(match[1], /^Ai/);
  });

  it("the AI-1.1 migration only creates the AI quota table and indexes, and only backfills it from the AI usage log", () => {
    const sql = read("prisma/migrations/20261206090000_ai_quota_reservations/migration.sql").replace(/^--.*$/gm, "");
    assert.ok(!/\bDROP\b|\bTRUNCATE\b|\bDELETE\b|\bRENAME\b|\bALTER\b|\bUPDATE\b/i.test(sql));
    assert.deepEqual([...sql.matchAll(/CREATE TABLE "(\w+)"/g)].map((m) => m[1]), ["AiQuotaReservation"]);
    for (const match of sql.matchAll(/CREATE INDEX "[^"]+" ON "(\w+)"/g)) assert.equal(match[1], "AiQuotaReservation");
    assert.deepEqual([...sql.matchAll(/INSERT INTO "(\w+)"/g)].map((m) => m[1]), ["AiQuotaReservation"]);
    assert.deepEqual([...sql.matchAll(/FROM "(\w+)"/g)].map((m) => m[1]), ["AiUsageRecord"]);
    assert.ok(!/FOREIGN KEY|REFERENCES/.test(sql), "no foreign key: the platform count must survive account deletion");
  });

  it("the Prisma schema diff for existing models is the single back-relation line", () => {
    const schema = read("prisma/schema.prisma");
    const user = schema.slice(schema.indexOf("model User {"), schema.indexOf("/// Customer address book"));
    assert.equal((user.match(/AiConversation/g) ?? []).length, 1);
    assert.ok(schema.indexOf("model AiConversation") > schema.indexOf("model SupportMessage"), "AI models are appended after all Commerce models");
  });

  it("the AI migration sorts after every Phase 4F migration and migration_lock is unchanged", () => {
    const names = readdirSync(join(ROOT, "prisma/migrations")).filter((n) => !n.endsWith(".toml")).sort();
    assert.equal(names[names.length - 1] >= "20261206090000_ai_quota_reservations", true);
    assert.ok(names.indexOf("20261206090000_ai_quota_reservations") > names.indexOf("20261205090000_ai_foundation"));
    assert.match(read("prisma/migrations/migration_lock.toml"), /provider = "postgresql"/);
  });
});

describe("Track B guards: configuration defaults", () => {
  it(".env.example documents the flags as OFF and defines no credential", () => {
    const example = read(".env.example");
    assert.match(example, /^NEXORA_AI_ENABLED=false$/m);
    assert.match(example, /^NEXORA_AI_CUSTOMER_ENABLED=false$/m);
    assert.match(example, /^NEXORA_AI_ADMIN_ENABLED=false$/m);
    assert.ok(!/NEXORA_AI_\w*(API_KEY|_KEY|SECRET|CREDENTIAL|PASSWORD|_TOKEN)=/.test(example));
  });

  it("relative paths used in this file resolve (sanity)", () => {
    assert.equal(relative(ROOT, join(ROOT, "lib")), "lib");
  });
});

describe("Track B guards: documentation honesty", () => {
  it("the parallel-execution document, baseline audit and provider evaluation exist and are linked from the roadmap or README", () => {
    for (const file of ["docs/track-b-parallel-execution.md", "docs/track-b-baseline-audit.md", "docs/nexora-intelligence-provider-evaluation.md", "CHECKPOINT_AI1.md"]) {
      assert.ok(read(file).length > 1000, file);
    }
    assert.match(read("docs/roadmap.md"), /track-b-parallel-execution\.md/);
    assert.match(read("README.md"), /track-b-parallel-execution\.md/);
  });

  it("historical AI-0 statements are preserved, annotated rather than deleted", () => {
    assert.match(read("docs/roadmap.md"), /No AI implementation \(AI-1 onward\) starts until Commerce Core Phase 9 is\s+complete and gate G0 is verified\./);
    assert.match(read("docs/nexora-intelligence.md"), /ADR-AI-012 \| The AI track starts only after Commerce Phase 9 and gate G0 \| Directed\. \*\*Superseded in part/);
    assert.match(read("CHECKPOINT_AI0.md"), /AI-1 requires Commerce Phase 9 complete and gate G0/);
    assert.match(read("CHECKPOINT_AI0.md"), /Addendum 2026-12-05/);
  });

  it("the production gate stays closed and no provider is selected in the documents or the code", () => {
    assert.match(read("docs/track-b-parallel-execution.md"), /\*\*Closed\.\*\*/);
    assert.match(read("docs/nexora-intelligence-provider-evaluation.md"), /No provider is selected, recommended or committed to/);
    assert.match(read("lib/intelligence/config.ts"), /export const PROVIDER_IDS = \["none", "fake"\] as const;/);
  });
});
