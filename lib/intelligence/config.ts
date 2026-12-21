import { z } from "@/lib/zod";

import type { AssistantKind } from "./types";

/**
 * Track B / AI-1: validated server-side configuration for the Intelligence Core.
 *
 * Deliberately separate from `lib/env.ts`: that file is shared with Commerce phases (Paymob, notifications), and
 * keeping Track B's settings out of it removes a merge-conflict hot spot. It follows the same approach (a Zod schema,
 * fail with named issues) and is pure so tests can pass any environment object. The server-only binding that reads
 * `process.env` is `config.server.ts`.
 *
 * Fail-closed rules:
 *  - Every flag defaults to OFF. With `NEXORA_AI_ENABLED` unset or false nothing else is read or validated, and no
 *    provider credential is needed or touched.
 *  - A malformed flag value, or an enabled configuration that is incomplete or unsafe, yields `ok: false`; the caller
 *    must treat the feature as disabled (never as "enabled with defaults").
 *  - No commercial provider is selected: `NEXORA_AI_PROVIDER` accepts `none` and `fake` only. The deterministic fake
 *    provider is refused when NODE_ENV is `production`.
 *  - No credential variable exists yet: a real provider adapter reads its own secret(s) on the server when it is
 *    added (docs/track-b-parallel-execution.md, provider decision).
 */

export const PROVIDER_IDS = ["none", "fake"] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export type ModelPricing = Readonly<{ inputMicrosPerMTok: number; outputMicrosPerMTok: number }>;

export type IntelligenceConfig = Readonly<{
  enabled: boolean;
  surfaces: Readonly<Record<AssistantKind, boolean>>;
  provider: ProviderId;
  models: Readonly<Record<AssistantKind, string>>;
  /** Estimated pricing per assistant's model, micro-USD per million tokens; null leaves cost unrecorded. */
  pricing: Readonly<Record<AssistantKind, ModelPricing | null>>;
  providerTimeoutMs: number;
  toolTimeoutMs: number;
  maxOutputTokens: number;
  maxToolRounds: number;
  retentionDays: Readonly<Record<AssistantKind, number>>;
  usageRetentionDays: number;
  dailyCallQuota: Readonly<Record<AssistantKind, number>>;
  globalDailyCallCeiling: number;
  /** AI-2: anonymous Customer AI. Off unless explicitly enabled AND every anonymous limit passes validation. */
  anonymous: AnonymousConfig;
}>;

export type AnonymousConfig = Readonly<{
  enabled: boolean;
  /** Provider-call slots per anonymous SESSION per rolling 24 h (a fairness limit; cookies can be discarded). */
  perSessionDailyCalls: number;
  /** Provider-call slots for ALL anonymous sessions together per rolling 24 h (the abuse-proof limit). Always below the platform ceiling. */
  platformDailyCalls: number;
  /** Maximum unexpired anonymous session rows (bounds the table; new sessions fail closed beyond it). */
  maxActiveSessions: number;
}>;

export const DISABLED_CONFIG: IntelligenceConfig = Object.freeze({
  enabled: false,
  surfaces: Object.freeze({ customer: false, admin: false }),
  provider: "none",
  models: Object.freeze({ customer: "", admin: "" }),
  pricing: Object.freeze({ customer: null, admin: null }),
  providerTimeoutMs: 20_000,
  toolTimeoutMs: 10_000,
  maxOutputTokens: 1_024,
  maxToolRounds: 4,
  retentionDays: Object.freeze({ customer: 30, admin: 30 }),
  usageRetentionDays: 365,
  dailyCallQuota: Object.freeze({ customer: 100, admin: 300 }),
  globalDailyCallCeiling: 5_000,
  anonymous: Object.freeze({ enabled: false, perSessionDailyCalls: 10, platformDailyCalls: 300, maxActiveSessions: 2_000 }),
});

export type ParsedIntelligenceConfig =
  | { ok: true; config: IntelligenceConfig }
  | { ok: false; issues: string[]; config: IntelligenceConfig };

type EnvSource = Readonly<Record<string, string | undefined>>;

const blankToUndefined = (value: unknown) => (typeof value === "string" && value.trim() === "" ? undefined : value);
const flag = z.preprocess(blankToUndefined, z.enum(["true", "false"]).default("false")).transform((value) => value === "true");
const boundedInt = (min: number, max: number, fallback: number) =>
  z.preprocess(blankToUndefined, z.coerce.number().int().min(min).max(max).default(fallback));
const optionalNonNegativeInt = z.preprocess(blankToUndefined, z.coerce.number().int().min(0).max(1_000_000_000).optional());
const modelName = z.preprocess(blankToUndefined, z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9._:/-]+$/, "must contain only letters, digits and . _ : / -").optional());

const flagsSchema = z.object({
  NEXORA_AI_ENABLED: flag,
  NEXORA_AI_CUSTOMER_ENABLED: flag,
  NEXORA_AI_ADMIN_ENABLED: flag,
  NEXORA_AI_ANONYMOUS_ENABLED: flag,
});

const settingsSchema = z.object({
  NEXORA_AI_PROVIDER: z.preprocess(blankToUndefined, z.enum(PROVIDER_IDS).default("none")),
  NEXORA_AI_MODEL_CUSTOMER: modelName,
  NEXORA_AI_MODEL_ADMIN: modelName,
  NEXORA_AI_PRICE_CUSTOMER_INPUT_MICROS_PER_MTOK: optionalNonNegativeInt,
  NEXORA_AI_PRICE_CUSTOMER_OUTPUT_MICROS_PER_MTOK: optionalNonNegativeInt,
  NEXORA_AI_PRICE_ADMIN_INPUT_MICROS_PER_MTOK: optionalNonNegativeInt,
  NEXORA_AI_PRICE_ADMIN_OUTPUT_MICROS_PER_MTOK: optionalNonNegativeInt,
  NEXORA_AI_PROVIDER_TIMEOUT_MS: boundedInt(1_000, 120_000, DISABLED_CONFIG.providerTimeoutMs),
  NEXORA_AI_TOOL_TIMEOUT_MS: boundedInt(500, 60_000, DISABLED_CONFIG.toolTimeoutMs),
  NEXORA_AI_MAX_OUTPUT_TOKENS: boundedInt(16, 8_192, DISABLED_CONFIG.maxOutputTokens),
  NEXORA_AI_MAX_TOOL_ROUNDS: boundedInt(1, 8, DISABLED_CONFIG.maxToolRounds),
  NEXORA_AI_RETENTION_DAYS_CUSTOMER: boundedInt(1, 365, DISABLED_CONFIG.retentionDays.customer),
  NEXORA_AI_RETENTION_DAYS_ADMIN: boundedInt(1, 365, DISABLED_CONFIG.retentionDays.admin),
  NEXORA_AI_USAGE_RETENTION_DAYS: boundedInt(30, 1_825, DISABLED_CONFIG.usageRetentionDays),
  NEXORA_AI_DAILY_CALLS_CUSTOMER: boundedInt(1, 100_000, DISABLED_CONFIG.dailyCallQuota.customer),
  NEXORA_AI_DAILY_CALLS_ADMIN: boundedInt(1, 100_000, DISABLED_CONFIG.dailyCallQuota.admin),
  NEXORA_AI_GLOBAL_DAILY_CALL_CEILING: boundedInt(1, 10_000_000, DISABLED_CONFIG.globalDailyCallCeiling),
  NEXORA_AI_ANON_DAILY_CALLS_PER_SESSION: boundedInt(1, 1_000, DISABLED_CONFIG.anonymous.perSessionDailyCalls),
  NEXORA_AI_ANON_GLOBAL_DAILY_CALL_CEILING: boundedInt(1, 10_000_000, DISABLED_CONFIG.anonymous.platformDailyCalls),
  NEXORA_AI_ANON_MAX_ACTIVE_SESSIONS: boundedInt(1, 1_000_000, DISABLED_CONFIG.anonymous.maxActiveSessions),
});

function issuesOf(error: z.ZodError): string[] {
  return error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`);
}

function pricingFrom(input: number | undefined, output: number | undefined): ModelPricing | null {
  if (input === undefined || output === undefined) return null;
  return Object.freeze({ inputMicrosPerMTok: input, outputMicrosPerMTok: output });
}

/**
 * Parse the Intelligence configuration from an environment-like object. Never throws and never reads
 * `process.env` itself.
 */
export function parseIntelligenceConfig(source: EnvSource): ParsedIntelligenceConfig {
  const flags = flagsSchema.safeParse(source);
  if (!flags.success) return { ok: false, issues: issuesOf(flags.error), config: DISABLED_CONFIG };

  if (!flags.data.NEXORA_AI_ENABLED) {
    // Master switch off: nothing else is read, so stray or malformed AI settings cannot affect the application.
    return { ok: true, config: DISABLED_CONFIG };
  }

  const settings = settingsSchema.safeParse(source);
  if (!settings.success) return { ok: false, issues: issuesOf(settings.error), config: DISABLED_CONFIG };

  const data = settings.data;
  const issues: string[] = [];

  if (data.NEXORA_AI_PROVIDER === "none") {
    issues.push("NEXORA_AI_PROVIDER: must be set when NEXORA_AI_ENABLED=true (no commercial provider has been approved; use `fake` outside production)");
  }
  if (data.NEXORA_AI_PROVIDER === "fake" && source.NODE_ENV === "production") {
    issues.push("NEXORA_AI_PROVIDER: the fake provider is not allowed when NODE_ENV=production");
  }
  if (!flags.data.NEXORA_AI_CUSTOMER_ENABLED && !flags.data.NEXORA_AI_ADMIN_ENABLED) {
    issues.push("NEXORA_AI_ENABLED=true needs at least one of NEXORA_AI_CUSTOMER_ENABLED / NEXORA_AI_ADMIN_ENABLED");
  }
  const halfPriced = (a: number | undefined, b: number | undefined) => (a === undefined) !== (b === undefined);
  if (halfPriced(data.NEXORA_AI_PRICE_CUSTOMER_INPUT_MICROS_PER_MTOK, data.NEXORA_AI_PRICE_CUSTOMER_OUTPUT_MICROS_PER_MTOK)) {
    issues.push("NEXORA_AI_PRICE_CUSTOMER_*: set both the input and the output price or neither");
  }
  if (halfPriced(data.NEXORA_AI_PRICE_ADMIN_INPUT_MICROS_PER_MTOK, data.NEXORA_AI_PRICE_ADMIN_OUTPUT_MICROS_PER_MTOK)) {
    issues.push("NEXORA_AI_PRICE_ADMIN_*: set both the input and the output price or neither");
  }
  if (flags.data.NEXORA_AI_ANONYMOUS_ENABLED) {
    if (!flags.data.NEXORA_AI_CUSTOMER_ENABLED) {
      issues.push("NEXORA_AI_ANONYMOUS_ENABLED=true needs NEXORA_AI_CUSTOMER_ENABLED=true (anonymous visitors use the customer assistant only)");
    }
    // The anonymous aggregate ceiling must leave capacity for signed-in customers: an abuser who mints anonymous sessions can
    // consume at most the anonymous ceiling, never the whole platform ceiling.
    if (data.NEXORA_AI_ANON_GLOBAL_DAILY_CALL_CEILING >= data.NEXORA_AI_GLOBAL_DAILY_CALL_CEILING) {
      issues.push("NEXORA_AI_ANON_GLOBAL_DAILY_CALL_CEILING: must be lower than NEXORA_AI_GLOBAL_DAILY_CALL_CEILING so anonymous traffic cannot exhaust the capacity of signed-in customers");
    }
  }
  if (issues.length > 0) return { ok: false, issues, config: DISABLED_CONFIG };

  const defaultModel = data.NEXORA_AI_PROVIDER === "fake" ? "fake-model-1" : "";
  const config: IntelligenceConfig = Object.freeze({
    enabled: true,
    surfaces: Object.freeze({ customer: flags.data.NEXORA_AI_CUSTOMER_ENABLED, admin: flags.data.NEXORA_AI_ADMIN_ENABLED }),
    provider: data.NEXORA_AI_PROVIDER,
    models: Object.freeze({
      customer: data.NEXORA_AI_MODEL_CUSTOMER ?? defaultModel,
      admin: data.NEXORA_AI_MODEL_ADMIN ?? defaultModel,
    }),
    pricing: Object.freeze({
      customer: pricingFrom(data.NEXORA_AI_PRICE_CUSTOMER_INPUT_MICROS_PER_MTOK, data.NEXORA_AI_PRICE_CUSTOMER_OUTPUT_MICROS_PER_MTOK),
      admin: pricingFrom(data.NEXORA_AI_PRICE_ADMIN_INPUT_MICROS_PER_MTOK, data.NEXORA_AI_PRICE_ADMIN_OUTPUT_MICROS_PER_MTOK),
    }),
    providerTimeoutMs: data.NEXORA_AI_PROVIDER_TIMEOUT_MS,
    toolTimeoutMs: data.NEXORA_AI_TOOL_TIMEOUT_MS,
    maxOutputTokens: data.NEXORA_AI_MAX_OUTPUT_TOKENS,
    maxToolRounds: data.NEXORA_AI_MAX_TOOL_ROUNDS,
    retentionDays: Object.freeze({ customer: data.NEXORA_AI_RETENTION_DAYS_CUSTOMER, admin: data.NEXORA_AI_RETENTION_DAYS_ADMIN }),
    usageRetentionDays: data.NEXORA_AI_USAGE_RETENTION_DAYS,
    dailyCallQuota: Object.freeze({ customer: data.NEXORA_AI_DAILY_CALLS_CUSTOMER, admin: data.NEXORA_AI_DAILY_CALLS_ADMIN }),
    globalDailyCallCeiling: data.NEXORA_AI_GLOBAL_DAILY_CALL_CEILING,
    anonymous: Object.freeze({
      enabled: flags.data.NEXORA_AI_ANONYMOUS_ENABLED,
      perSessionDailyCalls: data.NEXORA_AI_ANON_DAILY_CALLS_PER_SESSION,
      platformDailyCalls: data.NEXORA_AI_ANON_GLOBAL_DAILY_CALL_CEILING,
      maxActiveSessions: data.NEXORA_AI_ANON_MAX_ACTIVE_SESSIONS,
    }),
  });

  return { ok: true, config };
}

/** True only when the master switch, the customer surface and the anonymous switch are all on. */
export function isAnonymousEnabled(config: IntelligenceConfig): boolean {
  return config.enabled && config.surfaces.customer && config.anonymous.enabled;
}

/** True only when the master switch and this assistant's own switch are both on. */
export function isSurfaceEnabled(config: IntelligenceConfig, assistant: AssistantKind): boolean {
  return config.enabled && config.surfaces[assistant];
}
