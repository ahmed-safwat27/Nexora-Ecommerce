import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { PrismaClient } from "../../lib/generated/prisma/client";
import { handleChatPost, type HttpDeps } from "../../lib/intelligence/http";
import { FakeProvider, type FakeScript } from "../../lib/intelligence/provider/fake";
import type { AiRateLimiter } from "../../lib/intelligence/rate-limiter";
import type { AiDb } from "../../lib/intelligence/usage";
import { enabledConfig, httpDeps } from "./intelligence";

/**
 * Track B / AI-1.1 test harness: independent "application instances" against ONE PostgreSQL database.
 *
 * An instance has its own connection pool (so its queries run in separate database sessions, exactly like another
 * server process would), its own Prisma client, its own rate limiter and its own provider object. The database lives in a
 * private schema created for the test file, so global (platform-wide) counts start from a known state and cannot be
 * disturbed by other test files that run in parallel against the same database.
 */

export const MIGRATIONS_DIR = join(__dirname, "../../prisma/migrations");

export function migrationNames(): string[] {
  return readdirSync(MIGRATIONS_DIR, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
}

/** Create a private schema and apply the given migrations (default: all) to it, in order. */
export async function createPrivateSchema(connectionString: string, only?: (name: string) => boolean): Promise<string> {
  const { Pool } = await import("pg");
  const schema = `aiq_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const pool = new Pool({ connectionString, max: 1 });
  const client = await pool.connect();
  try {
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    for (const name of migrationNames().filter(only ?? (() => true))) {
      await client.query(readFileSync(join(MIGRATIONS_DIR, name, "migration.sql"), "utf8"));
    }
  } finally {
    client.release();
    await pool.end();
  }
  return schema;
}

export async function applyMigrationToSchema(connectionString: string, schema: string, name: string): Promise<void> {
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString, max: 1 });
  const client = await pool.connect();
  try {
    await client.query(`SET search_path TO "${schema}"`);
    await client.query(readFileSync(join(MIGRATIONS_DIR, name, "migration.sql"), "utf8"));
  } finally {
    client.release();
    await pool.end();
  }
}

export async function dropSchema(connectionString: string, schema: string): Promise<void> {
  const { Pool } = await import("pg");
  const pool = new Pool({ connectionString, max: 1 });
  try {
    await pool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  } finally {
    await pool.end();
  }
}

export type Instance = { prisma: PrismaClient; pool: { end: () => Promise<void> }; rateLimiter: AiRateLimiter; close: () => Promise<void> };

/** A limiter that never blocks: proves the DAILY quota does not lean on the per-minute limiter. */
export const permissiveLimiter: AiRateLimiter = {
  async consume() {
    return { allowed: true, remaining: 999, retryAfterSeconds: 0 } as Awaited<ReturnType<AiRateLimiter["consume"]>>;
  },
};

export async function createInstance(connectionString: string, schema: string, rateLimiter: AiRateLimiter = permissiveLimiter, poolSize = 12): Promise<Instance> {
  const [{ Pool }, { PrismaPg }, { PrismaClient: Client }] = await Promise.all([import("pg"), import("@prisma/adapter-pg"), import("../../lib/generated/prisma/client")]);
  const pool = new Pool({ connectionString, max: poolSize });
  const prisma = new Client({ adapter: new PrismaPg(pool, { schema }) });
  return {
    prisma,
    pool,
    rateLimiter,
    close: async () => {
      await prisma.$disconnect();
      await pool.end();
    },
  };
}

/** Shared provider-call accounting across every instance in a test. */
export class CallCounter {
  total = 0;
  record() {
    this.total += 1;
  }
}

export function slowScript(counter: CallCounter, ms = 60, text = "ok"): FakeScript {
  return async () => {
    counter.record();
    if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
    return { text, toolCalls: [], usage: { inputTokens: 5, outputTokens: 5 }, finishReason: "stop" };
  };
}

export function toolThenAnswerScript(counter: CallCounter, toolName = "getShippingPolicy"): FakeScript {
  return async (request) => {
    counter.record();
    const last = request.messages[request.messages.length - 1];
    if (last.role === "user") return { text: "", toolCalls: [{ id: "t1", name: toolName, arguments: "{}" }], usage: { inputTokens: 5, outputTokens: 5 }, finishReason: "tool_calls" };
    return { text: "done", toolCalls: [], usage: { inputTokens: 5, outputTokens: 5 }, finishReason: "stop" };
  };
}

export function depsFor(instance: Instance, provider: FakeProvider, config = enabledConfig(), dbOverride?: AiDb): (sessionUserId: string) => HttpDeps {
  return (sessionUserId) => {
    const base = httpDeps({ db: dbOverride ?? (instance.prisma as unknown as AiDb), session: sessionUserId, config, provider });
    return {
      ...base,
      rateLimiter: instance.rateLimiter,
      findUserRole: async (id) => (await instance.prisma.user.findUnique({ where: { id }, select: { role: true } }))?.role ?? null,
    };
  };
}

export function chatRequest(assistant: "customer" | "admin", message = "hello") {
  return new Request("https://shop.example/api/ai/chat", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://shop.example" },
    body: JSON.stringify({ message }),
  });
}

export const sendChat = (deps: HttpDeps, assistant: "customer" | "admin" = "customer", message = "hello") => handleChatPost(deps, assistant, chatRequest(assistant, message));

export async function createUsers(prisma: PrismaClient, count: number, role: "USER" | "ADMIN" = "USER"): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < count; i += 1) {
    ids.push((await prisma.user.create({ data: { email: `q-${randomUUID()}@example.com`, name: "q", role } })).id);
  }
  return ids;
}

export function summarize(responses: Response[]): { ok: number; limited: number; other: number[] } {
  const other: number[] = [];
  let ok = 0;
  let limited = 0;
  for (const response of responses) {
    if (response.status === 200) ok += 1;
    else if (response.status === 429) limited += 1;
    else other.push(response.status);
  }
  return { ok, limited, other };
}
