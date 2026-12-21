import { createHash } from "node:crypto";

import { buildClearCookie, buildSessionCookie, anonymousCookieName, createSession, deleteAnonymousSession, discardUnusedSession, findSession, getAnonymousMessages, isSecureRequest, readCookie } from "./anonymous";
import { isAnonymousEnabled } from "./config";
import { chatBodySchema, CHAT_ERROR_STATUS, errorResponse, isSameOriginRequest, json, type HttpDeps } from "./http";
import { runChatTurn } from "./orchestrator";
import { AI_RATE_LIMITS } from "./rate-limiter";
import { sanitizeUserText } from "./sanitize";
import { AI_LIMITS, type AnonymousPrincipal } from "./types";

/**
 * Track B / AI-2: the anonymous (signed-out) Customer AI HTTP boundary. Routes: POST /api/ai/public/chat, GET and DELETE /api/ai/public/session.
 *
 * DEPLOYMENT DEPENDENCY (Track A, AI2-T1): `proxy.ts` sends every signed-out request on a non-public path to /auth/signin, and these three paths are not
 * on `isPublicStorefrontPath` yet, so anonymous visitors cannot reach them until Track A's allow-list admits them (see
 * tests/customer-proxy-dependency.test.ts and docs/customer-intelligence.md). Nothing here weakens that gate; it is simply not opened by Track B.
 *
 * Order, and why:
 *   1. anonymous mode must be enabled (master flag + customer surface + anonymous flag)   -> else 404, nothing else runs
 *   2. mutating requests: same-origin check                                                 -> else 403
 *   3. a SIGNED-IN visitor is refused (409): they use their account assistant. This stops a signed-in customer from drawing on the
 *      anonymous quota, and keeps the two identities from ever being mixed on one request.
 *   4. body validation (strict) BEFORE a session is created, so malformed requests never mint sessions
 *   5. the session comes only from the server-issued HttpOnly cookie (a token the client invents matches no row and is ignored;
 *      the server then issues a NEW session, so there is no way to choose, guess or share another visitor's session)
 *
 * The body carries only `message` and an optional page `context`: `conversationId`, user ids, roles and assistants are rejected as
 * unknown keys (the account route's `conversationId` is meaningless here: the session IS the conversation).
 *
 * The per-client limiters below key on a hash of a client-influenced address header, are in memory and per instance, and are a courtesy
 * layer only. What bounds anonymous cost is the PostgreSQL quota (per session, all anonymous sessions together, and the platform).
 */
const anonymousBodySchema = chatBodySchema.omit({ conversationId: true });

/**
 * A short hash of the best-effort client address, or null when the request carries none. With no address there is NO per-client bucket
 * (a shared "unknown" bucket would let a few requests lock out every visitor behind a proxy that does not forward addresses); the
 * database-backed anonymous quotas and the active-session cap are the limits that always apply.
 */
function clientKey(request: Request): string | null {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || request.headers.get("x-real-ip")?.trim();
  if (!forwarded) return null;
  return createHash("sha256").update(forwarded.slice(0, 100)).digest("hex").slice(0, 16);
}

async function clientLimit(deps: HttpDeps, client: string | null, name: string, config: Parameters<HttpDeps["rateLimiter"]["consume"]>[1]) {
  if (client === null) return { allowed: true as const, retryAfterSeconds: 0 };
  return deps.rateLimiter.consume(`ai:anon:${name}:${client}`, config);
}

type AnonGate = { ok: true } | { ok: false; response: Response };

async function gate(deps: HttpDeps, request: Request, mutating: boolean): Promise<AnonGate> {
  if (!isAnonymousEnabled(deps.config)) return { ok: false, response: errorResponse(404, "not_found") };
  if (mutating && !isSameOriginRequest(request, deps.appUrl)) return { ok: false, response: errorResponse(403, "forbidden_origin") };
  if (await deps.getSessionUserId()) return { ok: false, response: errorResponse(409, "signed_in") };
  return { ok: true };
}

async function currentSession(deps: HttpDeps, request: Request): Promise<AnonymousPrincipal | null> {
  const secure = isSecureRequest(request);
  return findSession(deps.db, readCookie(request.headers.get("cookie"), anonymousCookieName(secure)), deps.now());
}

export async function handleAnonymousChatPost(deps: HttpDeps, request: Request): Promise<Response> {
  const checked = await gate(deps, request, true);
  if (!checked.ok) return checked.response;

  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("application/json")) return errorResponse(415, "unsupported_media_type");
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > AI_LIMITS.maxRequestBodyBytes) return errorResponse(413, "payload_too_large");
  const text = await request.text();
  if (new TextEncoder().encode(text).length > AI_LIMITS.maxRequestBodyBytes) return errorResponse(413, "payload_too_large");

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return errorResponse(400, "invalid_request");
  }
  const body = anonymousBodySchema.safeParse(raw);
  if (!body.success) return errorResponse(400, "invalid_request");
  const message = sanitizeUserText(body.data.message);
  if (message.length === 0 || message.length > AI_LIMITS.maxUserMessageChars) return errorResponse(400, "invalid_request");

  const client = clientKey(request);
  const secure = isSecureRequest(request);
  const now = deps.now();

  // Before any session is created, so a rate-limited visitor leaves nothing behind.
  const limited = await clientLimit(deps, client, "chat", AI_RATE_LIMITS.ANON_CHAT_PER_CLIENT);
  if (!limited.allowed) return errorResponse(429, "rate_limited", { "Retry-After": String(limited.retryAfterSeconds) });

  let principal = await currentSession(deps, request);
  let issuedCookie: string | null = null;
  if (!principal) {
    const create = await clientLimit(deps, client, "create", AI_RATE_LIMITS.ANON_SESSION_CREATE_PER_CLIENT);
    if (!create.allowed) return errorResponse(429, "rate_limited", { "Retry-After": String(create.retryAfterSeconds) });
    let created;
    try {
      created = await createSession(deps.db, { now, maxActiveSessions: deps.config.anonymous.maxActiveSessions });
    } catch {
      return errorResponse(503, "provider_unavailable"); // fail closed
    }
    if (!created.ok) return errorResponse(503, "provider_unavailable"); // session table at its cap: no new visitors until sessions expire
    principal = created.principal;
    issuedCookie = buildSessionCookie({ token: created.token, expiresAt: created.expiresAt, now, secure });
  }
  const cookieHeaders: Record<string, string> = issuedCookie ? { "Set-Cookie": issuedCookie } : {};

  let result: Awaited<ReturnType<typeof runChatTurn>> | null = null;
  let kept = true;
  try {
    const pageContext = body.data.context && deps.resolvePageContext ? await deps.resolvePageContext(body.data.context) : null;
    result = await runChatTurn(deps, principal, { message, locale: await deps.getLocale(), pageContext });
  } finally {
    // A new visitor whose turn never reached the quota gets no session (see anonymous.ts). Cleanup failure is not an error for the
    // visitor: the row still expires.
    if (issuedCookie && !result?.ok) {
      try {
        kept = !(await discardUnusedSession(deps.db, principal));
      } catch {
        /* keep the cookie */
      }
    }
  }

  if (!result.ok) {
    const headers: Record<string, string> = { ...(kept ? cookieHeaders : {}), ...(result.retryAfterSeconds ? { "Retry-After": String(result.retryAfterSeconds) } : {}) };
    const publicCode = result.code === "quota_unavailable" ? "provider_unavailable" : result.code;
    return errorResponse(CHAT_ERROR_STATUS[result.code], publicCode, headers);
  }
  return json(200, { reply: result.reply, references: result.references }, cookieHeaders);
}

export async function handleAnonymousSessionGet(deps: HttpDeps, request: Request): Promise<Response> {
  const checked = await gate(deps, request, false);
  if (!checked.ok) return checked.response;
  const limited = await clientLimit(deps, clientKey(request), "read", AI_RATE_LIMITS.ANON_READ_PER_CLIENT);
  if (!limited.allowed) return errorResponse(429, "rate_limited", { "Retry-After": String(limited.retryAfterSeconds) });

  // Reading never creates a session: a visitor with no (valid) cookie simply has no history.
  const principal = await currentSession(deps, request);
  const messages = principal ? await getAnonymousMessages(deps.db, principal, deps.now()) : [];
  return json(200, { messages: messages.map((m) => ({ id: m.id, role: m.role, content: m.content, createdAt: m.createdAt.toISOString() })) });
}

export async function handleAnonymousSessionDelete(deps: HttpDeps, request: Request): Promise<Response> {
  const checked = await gate(deps, request, true);
  if (!checked.ok) return checked.response;
  const principal = await currentSession(deps, request);
  if (principal) await deleteAnonymousSession(deps.db, principal);
  // Always clear the cookie, and answer the same way whether or not a session existed.
  return json(200, { deleted: true }, { "Set-Cookie": buildClearCookie(isSecureRequest(request)) });
}
