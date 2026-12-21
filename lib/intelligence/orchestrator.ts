import { reportServerError } from "@/lib/observability";
import type { IntelligenceConfig } from "./config";
import { buildInitialRequest } from "./context";
import { findOwnedConversation, loadHistoryWindow, persistTurn } from "./conversations";
import { normalizeProviderError } from "./errors";
import { callProvider } from "./provider/call";
import type { ModelProvider, ProviderMessage, ProviderRequest } from "./provider/types";
import { AI_RATE_LIMITS, type AiRateLimiter } from "./rate-limiter";
import { deriveTitle, sanitizeAssistantText, sanitizeUserText } from "./sanitize";
import { executeToolCall, rejectToolCall, serializeEnvelope } from "./tools/pipeline";
import type { ToolRegistry } from "./tools/registry";
import { AI_LIMITS, isAnonymousActor, type Actor, type AssistantKind, type ChatLocale, type Principal } from "./types";
import { reserveAnonymousModelCall, reserveModelCall } from "./quota";
import { anonymousMessageCount, loadAnonymousHistoryWindow, persistAnonymousTurn, verifyAnonymousSession } from "./anonymous";
import { extractProductReferences, mergeReferences, type ProductReference } from "./customer/references";
import type { ResolvedPageContext } from "./services/page-context";
import { estimateCostMicros, recordUsage, type AiDb } from "./usage";
import { verifyPrincipal, type FindUserRole } from "./principal";

/**
 * Track B / AI-1: one chat turn, end to end.
 *
 *  rate limit -> ownership-checked history -> [reserve quota slot -> model call -> tool calls]* -> sanitize -> persist
 *
 * Daily quotas (AI-1.1): a slot is reserved atomically in the database (`quota.ts`) immediately BEFORE every provider call,
 * never refunded, and a failed reservation means the provider is not called. The usage rows below are an audit log only.
 *
 * AI-2: the same turn runs for an ANONYMOUS visitor (`AnonymousPrincipal`, customer assistant only). The differences are exactly: the
 * rate-limit key, the conversation store (the visitor's single session conversation, no conversation id), the quota reservation
 * (`reserveAnonymousModelCall`: per session, anonymous aggregate, platform), the identity re-verification (session still valid), and
 * the usage subject (the session id). The tool pipeline refuses every non-PUBLIC tool for an anonymous actor before any data access.
 *
 * Nothing is persisted unless the whole turn succeeds (no orphan user message, no empty conversation); usage rows are
 * written for every model and tool call whether it succeeded or not. The caller supplies an already-resolved
 * `Principal`; this module never reads a session, a header or a request body.
 */

export type ChatErrorCode =
  | "rate_limited"
  | "quota_exceeded"
  | "quota_unavailable"
  | "not_found"
  | "conversation_full"
  | "provider_timeout"
  | "provider_unavailable"
  | "provider_error"
  | "empty_response"
  | "tool_loop_exceeded"
  | "internal";

export type ChatTurnResult =
  | {
      ok: true;
      /** Null for an anonymous visitor: the session itself is the conversation and there is no id to address. */
      conversationId: string | null;
      reply: { id: string; content: string; createdAt: string };
      sanitizedChanged: boolean;
      /** Real catalog products returned by tools this turn (empty unless the customer assistant used product tools). */
      references: readonly ProductReference[];
    }
  | { ok: false; code: ChatErrorCode; retryAfterSeconds?: number };

export type IntelligenceDeps = Readonly<{
  db: AiDb;
  config: IntelligenceConfig;
  /** Lazy so that a disabled feature never constructs a provider. */
  getProvider: () => ModelProvider;
  registries: Readonly<Record<AssistantKind, ToolRegistry>>;
  rateLimiter: AiRateLimiter;
  findUserRole: FindUserRole;
  now: () => Date;
}>;

function chatLimit(assistant: AssistantKind) {
  return assistant === "admin" ? AI_RATE_LIMITS.CHAT_ADMIN_PER_USER : AI_RATE_LIMITS.CHAT_CUSTOMER_PER_USER;
}

export async function runChatTurn(
  deps: IntelligenceDeps,
  actor: Actor,
  input: { conversationId?: string; message: string; locale: ChatLocale; pageContext?: ResolvedPageContext | null },
): Promise<ChatTurnResult> {
  const { config, db } = deps;
  const anon = isAnonymousActor(actor) ? actor : null;
  // Exactly one of `anon` / `principal` is set. `subjectId` is the id used for the rate limit and usage rows.
  const principal = (anon ? null : actor) as Principal;
  const subjectId = anon ? anon.sessionId : principal.userId;
  if (anon && !config.anonymous.enabled) return { ok: false, code: "internal" };
  const assistant = actor.assistant;
  const registry = deps.registries[assistant];
  const userText = sanitizeUserText(input.message);
  if (userText.length === 0 || userText.length > AI_LIMITS.maxUserMessageChars) return { ok: false, code: "internal" };

  // 1. per-minute limit (in-memory adapter today; see rate-limiter.ts)
  const limit = await deps.rateLimiter.consume(anon ? `ai:chat:${assistant}:anon:${anon.sessionId}` : `ai:chat:${assistant}:${principal.userId}`, chatLimit(assistant));
  if (!limit.allowed) return { ok: false, code: "rate_limited", retryAfterSeconds: limit.retryAfterSeconds };

  // 2. ownership-checked conversation and history (before any quota slot is spent on a request that cannot proceed)
  let conversationId: string | null = null;
  let history: Array<{ role: "USER" | "ASSISTANT"; content: string }> = [];
  if (anon) {
    // The session is the conversation: a conversation id from an anonymous client is meaningless and refused.
    if (input.conversationId) return { ok: false, code: "not_found" };
    const count = await anonymousMessageCount(db, anon, deps.now());
    if (count === null) return { ok: false, code: "not_found" };
    if (count + 2 > AI_LIMITS.maxAnonymousMessages) return { ok: false, code: "conversation_full" };
    history = await loadAnonymousHistoryWindow(db, anon, deps.now());
  } else if (input.conversationId) {
    const owned = await findOwnedConversation(db, principal, input.conversationId, deps.now());
    if (!owned) return { ok: false, code: "not_found" };
    if (owned.messageCount + 2 > AI_LIMITS.maxMessagesPerConversation) return { ok: false, code: "conversation_full" };
    conversationId = owned.id;
    history = await loadHistoryWindow(db, principal, owned.id, deps.now());
  }

  // 3. model/tool loop
  const provider = deps.getProvider();
  const model = config.models[assistant];
  const pricing = config.pricing[assistant];
  const initial: ProviderRequest = buildInitialRequest({
    registry,
    locale: input.locale,
    model,
    maxOutputTokens: config.maxOutputTokens,
    history,
    userText,
    customer: assistant === "customer" && registry.get("searchProducts") ? { customerAi: true, anonymous: anon !== null, pageContext: input.pageContext ?? null } : undefined,
  });
  const turnMessages: ProviderMessage[] = [...initial.messages];
  const pipelineDeps = {
    verifyPrincipal: (p: Principal) => verifyPrincipal(p, deps.findUserRole),
    verifyAnonymous: (p: Parameters<typeof verifyAnonymousSession>[1]) => verifyAnonymousSession(db, p, deps.now()),
    recordToolUsage: async (entry: { toolName: string; outcome: "SUCCESS" | "TOOL_REJECTED" | "TOOL_ERROR"; errorCode?: string; latencyMs: number }) => {
      await track(recordUsage(db, { kind: "TOOL_CALL", assistant, userId: subjectId, conversationId, providerId: provider.id, ...entry }));
    },
    now: deps.now,
    defaultTimeoutMs: config.toolTimeoutMs,
  };

  // Usage rows written before the conversation exists (first turn) are linked to it after a successful persist.
  const usageIds: string[] = [];
  const track = async (pending: Promise<string | null>) => {
    const id = await pending;
    if (id) usageIds.push(id);
  };

  // One slot per provider call attempt (see quota.ts for the accounting contract). Customers only ever see
  // `quota_exceeded` or the generic "assistant unavailable"; neither says which limit, how many are left, or why.
  const quotaLimits = { perUserDaily: config.dailyCallQuota[assistant], platformDaily: config.globalDailyCallCeiling };
  const anonymousLimits = { perSessionDaily: config.anonymous.perSessionDailyCalls, anonymousPlatformDaily: config.anonymous.platformDailyCalls, platformDaily: config.globalDailyCallCeiling };
  const reserveSlot = async (): Promise<ChatErrorCode | null> => {
    try {
      const decision = anon ? await reserveAnonymousModelCall(db, anon, anonymousLimits, deps.now()) : await reserveModelCall(db, principal, quotaLimits, deps.now());
      return decision.granted ? null : "quota_exceeded";
    } catch (error) {
      // Fail closed: if the reservation cannot be made, the provider must not be called.
      reportServerError("ai.quota.reserve_failed", { assistant }, error);
      return "quota_unavailable";
    }
  };

  let finalText: string | null = null;
  let references: readonly ProductReference[] = [];
  for (let round = 0; round <= config.maxToolRounds; round += 1) {
    const denied = await reserveSlot();
    if (denied) return { ok: false, code: denied };

    let outcome;
    try {
      outcome = await callProvider(provider, { ...initial, messages: turnMessages }, { timeoutMs: config.providerTimeoutMs });
    } catch (caught) {
      const error = normalizeProviderError(caught);
      await track(recordUsage(db, {
        kind: "MODEL_CALL",
        assistant,
        userId: subjectId,
        conversationId,
        providerId: provider.id,
        modelProfile: model,
        outcome: error.code === "timeout" ? "PROVIDER_TIMEOUT" : "PROVIDER_ERROR",
        errorCode: error.code,
        latencyMs: 0,
      }));
      reportServerError("ai.provider.error", { assistant, provider: provider.id }, error);
      if (error.code === "timeout") return { ok: false, code: "provider_timeout" };
      if (error.code === "unavailable" || error.code === "rate_limited") return { ok: false, code: "provider_unavailable" };
      return { ok: false, code: "provider_error" };
    }

    const { response, latencyMs } = outcome;
    await track(recordUsage(db, {
      kind: "MODEL_CALL",
      assistant,
      userId: subjectId,
      conversationId,
      providerId: provider.id,
      modelProfile: model,
      outcome: "SUCCESS",
      inputTokens: response.usage.inputTokens,
      outputTokens: response.usage.outputTokens,
      estimatedCostMicros: estimateCostMicros(pricing, response.usage),
      latencyMs,
    }));

    if (response.toolCalls.length === 0) {
      finalText = response.text;
      break;
    }
    if (round === config.maxToolRounds) return { ok: false, code: "tool_loop_exceeded" };

    turnMessages.push({ role: "assistant", content: response.text, toolCalls: response.toolCalls });
    for (const [index, call] of response.toolCalls.entries()) {
      const envelope =
        index >= AI_LIMITS.maxToolCallsPerRound
          ? rejectToolCall("limit_exceeded")
          : await executeToolCall(registry, actor, call, pipelineDeps, userText);
      if (assistant === "customer" && envelope.ok) references = mergeReferences(references, extractProductReferences(registry.get(call.name)?.name ?? "", envelope.data));
      turnMessages.push({ role: "tool", toolCallId: call.id, name: registry.get(call.name)?.name ?? "unknown", content: serializeEnvelope(envelope) });
    }
  }

  if (finalText === null) return { ok: false, code: "internal" };

  // 4. sanitize and persist
  const sanitized = sanitizeAssistantText(finalText);
  if (sanitized.text.length === 0) return { ok: false, code: "empty_response" };

  if (anon) {
    let stored;
    try {
      stored = await persistAnonymousTurn(db, anon, { userText, assistantText: sanitized.text, now: deps.now() });
    } catch (error) {
      reportServerError("ai.conversation.persist_failed", { assistant }, error);
      return { ok: false, code: "internal" };
    }
    if (!stored.ok) return { ok: false, code: stored.reason === "not_found" ? "not_found" : "conversation_full" };
    return {
      ok: true,
      conversationId: null,
      reply: { id: stored.assistantMessageId, content: sanitized.text, createdAt: stored.assistantCreatedAt.toISOString() },
      sanitizedChanged: sanitized.changed,
      references,
    };
  }

  let persisted;
  try {
    persisted = await persistTurn(db, principal, {
      conversationId,
      userText,
      assistantText: sanitized.text,
      title: deriveTitle(userText),
      now: deps.now(),
      retentionDays: config.retentionDays[assistant],
    });
  } catch (error) {
    // For example the account was deleted while the model was answering (foreign key violation). Nothing was stored.
    reportServerError("ai.conversation.persist_failed", { assistant }, error);
    return { ok: false, code: "internal" };
  }
  if (!persisted.ok) return { ok: false, code: persisted.reason };

  if (conversationId === null && usageIds.length > 0) {
    try {
      await db.aiUsageRecord.updateMany({ where: { id: { in: usageIds }, userId: principal.userId }, data: { conversationId: persisted.conversationId } });
    } catch (error) {
      reportServerError("ai.usage.link_failed", { assistant }, error);
    }
  }

  return {
    ok: true,
    conversationId: persisted.conversationId,
    reply: { id: persisted.assistantMessageId, content: sanitized.text, createdAt: persisted.assistantCreatedAt.toISOString() },
    sanitizedChanged: sanitized.changed,
    references,
  };
}
