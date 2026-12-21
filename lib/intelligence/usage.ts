import type { PrismaClient } from "@/lib/generated/prisma/client";
import { reportServerError } from "@/lib/observability";
import { ASSISTANT_DB, type AssistantKind } from "./types";
import type { ModelPricing } from "./config";

/** The Prisma delegates Intelligence services use. Tests pass a client built on their own database. */
export type AiDb = Pick<PrismaClient, "aiConversation" | "aiMessage" | "aiUsageRecord" | "aiQuotaReservation" | "aiAnonSession" | "aiAnonMessage" | "$transaction">;

export type UsageEntry =
  | Readonly<{
      kind: "MODEL_CALL";
      assistant: AssistantKind;
      userId: string;
      conversationId: string | null;
      providerId: string;
      modelProfile: string;
      outcome: "SUCCESS" | "PROVIDER_ERROR" | "PROVIDER_TIMEOUT";
      errorCode?: string;
      inputTokens?: number;
      outputTokens?: number;
      estimatedCostMicros?: number | null;
      latencyMs: number;
    }>
  | Readonly<{
      kind: "TOOL_CALL";
      assistant: AssistantKind;
      userId: string;
      conversationId: string | null;
      providerId: string;
      toolName: string;
      outcome: "SUCCESS" | "TOOL_REJECTED" | "TOOL_ERROR";
      errorCode?: string;
      latencyMs: number;
    }>;

/** micro-USD for one call, rounded up; null when the model profile has no pricing. */
export function estimateCostMicros(pricing: ModelPricing | null, usage: { inputTokens: number; outputTokens: number }): number | null {
  if (!pricing) return null;
  const micros = (usage.inputTokens * pricing.inputMicrosPerMTok + usage.outputTokens * pricing.outputMicrosPerMTok) / 1_000_000;
  return Math.min(2_000_000_000, Math.ceil(micros));
}

/**
 * Persist one usage row. Best effort by design: accounting must not turn a successful answer into an error, so a
 * failed write is logged (event name, assistant, error class only; never content) and swallowed. The per-user quota
 * therefore under-counts only if the database is failing, in which case chat persistence fails too.
 * Returns the new row's id, or null when the write failed.
 */
export async function recordUsage(db: Pick<AiDb, "aiUsageRecord">, entry: UsageEntry): Promise<string | null> {
  try {
    const row = await db.aiUsageRecord.create({
      data: {
        kind: entry.kind,
        assistant: ASSISTANT_DB[entry.assistant],
        userId: entry.userId,
        conversationId: entry.conversationId,
        providerId: entry.providerId,
        modelProfile: entry.kind === "MODEL_CALL" ? entry.modelProfile : null,
        toolName: entry.kind === "TOOL_CALL" ? entry.toolName : null,
        outcome: entry.outcome,
        errorCode: entry.errorCode ?? null,
        inputTokens: entry.kind === "MODEL_CALL" ? (entry.inputTokens ?? null) : null,
        outputTokens: entry.kind === "MODEL_CALL" ? (entry.outputTokens ?? null) : null,
        estimatedCostMicros: entry.kind === "MODEL_CALL" ? (entry.estimatedCostMicros ?? null) : null,
        latencyMs: Math.max(0, Math.round(entry.latencyMs)),
      },
      select: { id: true },
    });
    return row.id;
  } catch (error) {
    reportServerError("ai.usage.record_failed", { assistant: entry.assistant, kind: entry.kind }, error);
    return null;
  }
}
