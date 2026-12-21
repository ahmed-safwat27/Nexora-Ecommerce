import { z } from "@/lib/zod";

import { isSurfaceEnabled } from "./config";
import { deleteConversation, getConversationMessages, listConversations } from "./conversations";
import { runChatTurn, type ChatErrorCode, type IntelligenceDeps } from "./orchestrator";
import { resolvePrincipal } from "./principal";
import { pageContextInputSchema, type ResolvedPageContext } from "./services/page-context";
import { AI_RATE_LIMITS } from "./rate-limiter";
import { sanitizeUserText } from "./sanitize";
import { AI_LIMITS, isAssistantKind, type AssistantKind, type ChatLocale, type Principal } from "./types";

/**
 * Track B / AI-1: the HTTP boundary (framework-free; the Next route handlers are one-line delegations).
 *
 * Order of every handler, and why:
 *   1. assistant segment must be a known assistant                   -> else 404
 *   2. that assistant's surface flag must be on                      -> else 404 (nothing else runs: no session read, no
 *      database access, no provider, so a disabled feature is indistinguishable from a route that does not exist)
 *   3. mutating requests: same-origin check                          -> else 403
 *   4. session user id, then a database-derived principal            -> 401 / 403
 *   5. per-user rate limit
 *   6. body validation (strict schema): unknown fields are rejected, so `role`, `userId`, `assistant`, `permissions`
 *      or anything else a client invents produces 400 and is never read
 * Identity and assistant come ONLY from the session, the database and the route; the body carries a message and an
 * optional conversation id, nothing else.
 */

export type HttpDeps = IntelligenceDeps &
  Readonly<{
    getSessionUserId: () => Promise<string | null>;
    getLocale: () => Promise<ChatLocale>;
    /**
     * AI-2: resolves a client-sent `{ type, slug }` against the public catalog (server-side; see services/page-context.ts). Optional so
     * deployments and tests without a catalog simply drop page context.
     */
    resolvePageContext?: (raw: unknown) => Promise<ResolvedPageContext | null>;
    /** AI-2.1: the operator-configured canonical URL, accepted by the same-origin check (see `isSameOriginRequest`). */
    appUrl?: string;
  }>;

const NO_STORE = { "Cache-Control": "no-store" } as const;

export function json(status: number, body: unknown, extraHeaders: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { ...NO_STORE, ...extraHeaders } });
}

export function errorResponse(status: number, code: string, extraHeaders: Record<string, string> = {}): Response {
  return json(status, { error: { code } }, extraHeaders);
}

export const chatBodySchema = z.strictObject({
  conversationId: z.string().uuid().optional(),
  message: z.string().min(1).max(AI_LIMITS.maxUserMessageChars * 2),
  /** AI-2, customer assistant only: the page the customer is viewing, as a validated identifier. Never page text. */
  context: pageContextInputSchema.optional(),
});

const conversationIdSchema = z.string().uuid();

export const CHAT_ERROR_STATUS: Record<ChatErrorCode, number> = {
  rate_limited: 429,
  quota_exceeded: 429,
  quota_unavailable: 503,
  not_found: 404,
  conversation_full: 409,
  provider_timeout: 504,
  provider_unavailable: 503,
  provider_error: 502,
  empty_response: 502,
  tool_loop_exceeded: 502,
  internal: 500,
};

/** Same-origin check for state-changing requests (defense in depth beside SameSite cookies). */
export function isSameOriginRequest(request: Request, appUrl?: string): boolean {
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite !== null && fetchSite !== "same-origin" && fetchSite !== "none") return false;

  const origin = request.headers.get("origin");
  if (origin !== null) {
    try {
      const from = new URL(origin).origin;
      // Behind a reverse proxy or custom domain, Next builds `request.url` from its own listen address, so the browser's Origin never
      // matches it. The operator-configured canonical URL is accepted too. No request header (Host, X-Forwarded-*) is trusted here.
      return from === new URL(request.url).origin || (Boolean(appUrl) && from === new URL(appUrl!).origin);
    } catch {
      return false;
    }
  }
  return true;
}

type Gate = { ok: true; assistant: AssistantKind; principal: Principal } | { ok: false; response: Response };

async function gate(deps: HttpDeps, assistantParam: string, request: Request, mutating: boolean): Promise<Gate> {
  if (!isAssistantKind(assistantParam)) return { ok: false, response: errorResponse(404, "not_found") };
  const assistant = assistantParam;
  if (!isSurfaceEnabled(deps.config, assistant)) return { ok: false, response: errorResponse(404, "not_found") };

  if (mutating && !isSameOriginRequest(request, deps.appUrl)) return { ok: false, response: errorResponse(403, "forbidden_origin") };

  const sessionUserId = await deps.getSessionUserId();
  const resolution = await resolvePrincipal(assistant, sessionUserId, deps.findUserRole);
  if (!resolution.ok) return { ok: false, response: errorResponse(resolution.status, resolution.code) };

  return { ok: true, assistant, principal: resolution.principal };
}

export async function handleChatPost(deps: HttpDeps, assistantParam: string, request: Request): Promise<Response> {
  const checked = await gate(deps, assistantParam, request, true);
  if (!checked.ok) return checked.response;

  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("application/json")) return errorResponse(415, "unsupported_media_type");

  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > AI_LIMITS.maxRequestBodyBytes) return errorResponse(413, "payload_too_large");
  const text = await request.text();
  if (new TextEncoder().encode(text).length > AI_LIMITS.maxRequestBodyBytes) return errorResponse(413, "payload_too_large");

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return errorResponse(400, "invalid_request");
  }
  const body = chatBodySchema.safeParse(raw);
  if (!body.success) return errorResponse(400, "invalid_request");

  const message = sanitizeUserText(body.data.message);
  if (message.length === 0 || message.length > AI_LIMITS.maxUserMessageChars) return errorResponse(400, "invalid_request");

  // The admin assistant has no page context. A client that sends one is wrong, not clever: reject rather than ignore.
  if (body.data.context && checked.assistant !== "customer") return errorResponse(400, "invalid_request");
  const pageContext = body.data.context && deps.resolvePageContext ? await deps.resolvePageContext(body.data.context) : null;

  const result = await runChatTurn(deps, checked.principal, {
    conversationId: body.data.conversationId,
    message,
    locale: await deps.getLocale(),
    pageContext,
  });

  if (!result.ok) {
    const headers: Record<string, string> = result.retryAfterSeconds ? { "Retry-After": String(result.retryAfterSeconds) } : {};
    // `quota_unavailable` (the quota ledger could not be reached; fail closed) is shown to clients as the generic
    // temporary-unavailability error so no quota implementation detail leaves the server.
    const publicCode = result.code === "quota_unavailable" ? "provider_unavailable" : result.code;
    return errorResponse(CHAT_ERROR_STATUS[result.code], publicCode, headers);
  }
  return json(200, { conversationId: result.conversationId, reply: result.reply, references: result.references });
}

async function readLimit(deps: HttpDeps, principal: Principal): Promise<Response | null> {
  const limit = await deps.rateLimiter.consume(`ai:read:${principal.assistant}:${principal.userId}`, AI_RATE_LIMITS.READ_PER_USER);
  return limit.allowed ? null : errorResponse(429, "rate_limited", { "Retry-After": String(limit.retryAfterSeconds) });
}

export async function handleListConversations(deps: HttpDeps, assistantParam: string, request: Request): Promise<Response> {
  const checked = await gate(deps, assistantParam, request, false);
  if (!checked.ok) return checked.response;
  const limited = await readLimit(deps, checked.principal);
  if (limited) return limited;

  const conversations = await listConversations(deps.db, checked.principal, deps.now());
  return json(200, {
    conversations: conversations.map((item) => ({ id: item.id, title: item.title, messageCount: item.messageCount, lastMessageAt: item.lastMessageAt.toISOString() })),
  });
}

export async function handleGetConversation(deps: HttpDeps, assistantParam: string, idParam: string, request: Request): Promise<Response> {
  const checked = await gate(deps, assistantParam, request, false);
  if (!checked.ok) return checked.response;
  const id = conversationIdSchema.safeParse(idParam);
  if (!id.success) return errorResponse(404, "not_found");
  const limited = await readLimit(deps, checked.principal);
  if (limited) return limited;

  const messages = await getConversationMessages(deps.db, checked.principal, id.data, deps.now());
  if (!messages) return errorResponse(404, "not_found");
  return json(200, {
    conversationId: id.data,
    messages: messages.map((message) => ({ id: message.id, role: message.role, content: message.content, createdAt: message.createdAt.toISOString() })),
  });
}

export async function handleDeleteConversation(deps: HttpDeps, assistantParam: string, idParam: string, request: Request): Promise<Response> {
  const checked = await gate(deps, assistantParam, request, true);
  if (!checked.ok) return checked.response;
  const id = conversationIdSchema.safeParse(idParam);
  if (!id.success) return errorResponse(404, "not_found");
  const limited = await readLimit(deps, checked.principal);
  if (limited) return limited;

  const deleted = await deleteConversation(deps.db, checked.principal, id.data);
  return deleted ? json(200, { deleted: true }) : errorResponse(404, "not_found");
}
