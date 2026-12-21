import { z } from "zod";

import { createAdminToolRegistry } from "../../lib/intelligence/admin/tools";
import { parseIntelligenceConfig, type IntelligenceConfig } from "../../lib/intelligence/config";
import { createCustomerToolRegistry } from "../../lib/intelligence/customer/tools";
import type { HttpDeps } from "../../lib/intelligence/http";
import type { PipelineDeps } from "../../lib/intelligence/tools/pipeline";
import { defineTool } from "../../lib/intelligence/tools/define";
import type { ModelProvider } from "../../lib/intelligence/provider/types";
import { FakeProvider } from "../../lib/intelligence/provider/fake";
import { createInMemoryRateLimiter } from "../../lib/intelligence/rate-limiter";
import type { AiDb } from "../../lib/intelligence/usage";

export const USER_A = "11111111-1111-4111-8111-111111111111";
export const USER_B = "22222222-2222-4222-8222-222222222222";
export const ADMIN_1 = "33333333-3333-4333-8333-333333333333";

export function enabledConfig(overrides: Record<string, string> = {}): IntelligenceConfig {
  const parsed = parseIntelligenceConfig({
    NEXORA_AI_ENABLED: "true",
    NEXORA_AI_CUSTOMER_ENABLED: "true",
    NEXORA_AI_ADMIN_ENABLED: "true",
    NEXORA_AI_PROVIDER: "fake",
    NODE_ENV: "test",
    ...overrides,
  });
  if (!parsed.ok) throw new Error(`test config invalid: ${parsed.issues.join("; ")}`);
  return parsed.config;
}

/** A database stand-in that fails the test if anything touches it: proves a code path made no database access. */
export function untouchableDb(): { db: AiDb; touched: () => number } {
  let touches = 0;
  const handler: ProxyHandler<object> = {
    get(_target, property) {
      if (property === "then") return undefined;
      touches += 1;
      throw new Error(`database touched unexpectedly: ${String(property)}`);
    },
  };
  return { db: new Proxy({}, handler) as unknown as AiDb, touched: () => touches };
}

export function roles(map: Record<string, string>) {
  return async (userId: string) => map[userId] ?? null;
}

export function httpDeps(args: {
  db: AiDb;
  config?: IntelligenceConfig;
  session?: string | null;
  roleMap?: Record<string, string>;
  provider?: ModelProvider;
  calls?: { session: number; provider: number; roleLookups: number };
}): HttpDeps {
  const calls = args.calls ?? { session: 0, provider: 0, roleLookups: 0 };
  const lookup = roles(args.roleMap ?? { [USER_A]: "USER", [USER_B]: "USER", [ADMIN_1]: "ADMIN" });
  return {
    db: args.db,
    config: args.config ?? enabledConfig(),
    getProvider: () => {
      calls.provider += 1;
      return args.provider ?? new FakeProvider();
    },
    registries: { customer: createCustomerToolRegistry(), admin: createAdminToolRegistry() },
    rateLimiter: createInMemoryRateLimiter(),
    findUserRole: async (id) => {
      calls.roleLookups += 1;
      return lookup(id);
    },
    now: () => new Date(),
    getSessionUserId: async () => {
      calls.session += 1;
      return args.session === undefined ? USER_A : args.session;
    },
    getLocale: async () => "en",
  };
}

export type DataSpy = { reads: number; lastInput: unknown };

/** A tool whose `execute` stands for "a domain service read": the spy counts how often data was reached. */
export function spyTool(assistant: "customer" | "admin", spy: DataSpy, name = "spyTool") {
  return defineTool({
    name,
    description: "reads data",
    assistant,
    inputSchema: z.strictObject({ query: z.string().max(40) }),
    outputSchema: z.strictObject({ value: z.string() }),
    dataClass: assistant === "admin" ? "INTERNAL" : "PUBLIC",
    effect: "read",
    provenanceDefinition: "test spy",
    async execute(_context, input) {
      spy.reads += 1;
      spy.lastInput = input;
      return { value: `result-for-${input.query}` };
    },
  });
}

export function pipelineDeps(overrides: Partial<PipelineDeps> & { usage?: Array<{ toolName: string; outcome: string; errorCode?: string }> } = {}): PipelineDeps {
  const usage = overrides.usage;
  return {
    verifyPrincipal: overrides.verifyPrincipal ?? (async () => true),
    ...(overrides.verifyAnonymous ? { verifyAnonymous: overrides.verifyAnonymous } : {}),
    recordToolUsage: overrides.recordToolUsage ?? (async (entry) => { usage?.push(entry); }),
    now: overrides.now ?? (() => new Date("2026-12-05T10:00:00.000Z")),
    defaultTimeoutMs: overrides.defaultTimeoutMs ?? 500,
  };
}
