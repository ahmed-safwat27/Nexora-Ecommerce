import { createHash, randomBytes } from "node:crypto";

import { AI_QUOTA_WINDOW_MS, insertAnonymousSession } from "./quota";
import { AI_LIMITS, mintAnonymousPrincipal, type AnonymousPrincipal } from "./types";
import type { AiDb } from "./usage";

/**
 * Track B / AI-2: anonymous Customer AI sessions.
 *
 * IDENTITY MODEL
 *   - The visitor's only credential is an opaque 256-bit random token that the SERVER generates and sets in an HttpOnly cookie.
 *     A token the client invents has no row and is simply ignored (a new session is created, which costs the client nothing but
 *     gives it no one else's identity). There is no client-chosen session id, user id, role, assistant or quota identity anywhere.
 *   - The database stores only SHA-256(token). The token is high-entropy, so a fast hash is the right tool here (the digest cannot
 *     be brute-forced back, and a plain equality lookup on the unique index is not a timing oracle for an unguessable value).
 *     A database leak therefore yields no usable session cookies.
 *   - The row id (`AiAnonSession.id`) is the quota identity and the conversation key. It never leaves the server.
 *
 * LIFETIME. Fixed: `expiresAt = createdAt + 24 h`, never extended. It equals the quota window on purpose: a visitor cannot refresh
 * the per-session quota merely by waiting for a session to lapse while its reservations still count. Expired rows are unreadable
 * immediately (every read filters on `expiresAt`) and deleted by `purgeExpiredAnonymousSessions` (messages cascade).
 *
 * ISOLATION. Anonymous history lives in its own tables and is addressed only through the session cookie, so there is no conversation
 * id to enumerate. Nothing here references `User`; signing in never merges or promotes anonymous history (the signed-in
 * conversation functions in `conversations.ts` cannot see these tables, and these functions cannot see `AiConversation`).
 *
 * A newly created session that never consumed a quota slot is discarded (`discardUnusedSession`), so every session that survives holds
 * at least one anonymous reservation. With the anonymous ceiling below the session cap (the defaults: 300 and 2000), requests that are
 * refused by quota or rate limits cannot fill the cap and lock new visitors out.
 *
 * BOUNDEDNESS. The number of unexpired sessions is capped (`maxActiveSessions`); creating one beyond the cap fails closed. Each
 * session holds at most `AI_LIMITS.maxAnonymousMessages` messages. A session row costs a few bytes; provider cost is bounded by the
 * anonymous quotas in `quota.ts`, not by this table.
 */

export const ANON_SESSION_TTL_MS = AI_QUOTA_WINDOW_MS;
export const ANON_COOKIE_PATH = "/api/ai/public";
const COOKIE_BASE_NAME = "nexora_ai_anon";

/** `__Secure-` is required by browsers to be set with `Secure`; used whenever the deployment is HTTPS (always in production). */
export function anonymousCookieName(secure: boolean): string {
  return secure ? `__Secure-${COOKIE_BASE_NAME}` : COOKIE_BASE_NAME;
}

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function generateSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function isWellFormedToken(value: unknown): value is string {
  return typeof value === "string" && TOKEN_PATTERN.test(value);
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Reads one cookie value from a `Cookie` header. Returns null when absent or malformed; never throws. */
export function readCookie(header: string | null, name: string): string | null {
  if (!header || header.length > 4096) return null;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return null;
}

/** Whether a request was made over HTTPS (directly, or behind a TLS-terminating proxy that says so). */
export function isSecureRequest(request: Request): boolean {
  try {
    if (new URL(request.url).protocol === "https:") return true;
  } catch {
    /* fall through */
  }
  return request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() === "https";
}

/**
 * Cookie attributes: HttpOnly (no script access), SameSite=Strict (only sent on same-site requests; the endpoints are called by
 * the site's own pages), Secure on HTTPS, a narrow Path, and Max-Age equal to the remaining session lifetime.
 */
export function buildSessionCookie(args: { token: string; expiresAt: Date; now: Date; secure: boolean }): string {
  const maxAge = Math.max(0, Math.floor((args.expiresAt.getTime() - args.now.getTime()) / 1000));
  return [
    `${anonymousCookieName(args.secure)}=${args.token}`,
    `Path=${ANON_COOKIE_PATH}`,
    `Max-Age=${maxAge}`,
    "HttpOnly",
    "SameSite=Strict",
    ...(args.secure ? ["Secure"] : []),
  ].join("; ");
}

export function buildClearCookie(secure: boolean): string {
  return [`${anonymousCookieName(secure)}=`, `Path=${ANON_COOKIE_PATH}`, "Max-Age=0", "HttpOnly", "SameSite=Strict", ...(secure ? ["Secure"] : [])].join("; ");
}

/** The valid, unexpired session for a cookie token, or null. A malformed token performs no database access. */
export async function findSession(db: AiDb, token: unknown, now: Date): Promise<AnonymousPrincipal | null> {
  if (!isWellFormedToken(token)) return null;
  const row = await db.aiAnonSession.findFirst({
    where: { tokenHash: hashSessionToken(token), expiresAt: { gt: now } },
    select: { id: true },
  });
  return row ? mintAnonymousPrincipal(row.id) : null;
}

/** Re-verification before every tool execution: the session must still exist and be unexpired. */
export async function verifyAnonymousSession(db: AiDb, principal: AnonymousPrincipal, now: Date): Promise<boolean> {
  const row = await db.aiAnonSession.findFirst({ where: { id: principal.sessionId, expiresAt: { gt: now } }, select: { id: true } });
  return row !== null;
}

export type CreateSessionResult =
  | Readonly<{ ok: true; token: string; principal: AnonymousPrincipal; expiresAt: Date }>
  | Readonly<{ ok: false; reason: "capacity" }>;

/**
 * Create a session. The active-session count and the insert run in one transaction under their own advisory lock (see
 * `insertAnonymousSession` in quota.ts), so the cap holds under concurrency. Rejects on infrastructure failure (the caller fails closed).
 */
export async function createSession(db: AiDb, args: { now: Date; maxActiveSessions: number }): Promise<CreateSessionResult> {
  const token = generateSessionToken();
  const expiresAt = new Date(args.now.getTime() + ANON_SESSION_TTL_MS);

  const created = await insertAnonymousSession(db, { tokenHash: hashSessionToken(token), now: args.now, expiresAt, maxActiveSessions: args.maxActiveSessions });

  if (!created) return { ok: false, reason: "capacity" };
  return { ok: true, token, principal: mintAnonymousPrincipal(created.id), expiresAt };
}

/** Remove a just-created session whose first turn never reserved a model call. A session that consumed quota is kept. */
export async function discardUnusedSession(db: AiDb, principal: AnonymousPrincipal): Promise<boolean> {
  const used = await db.aiQuotaReservation.count({ where: { userId: principal.sessionId, anonymous: true } });
  return used === 0 ? deleteAnonymousSession(db, principal) : false;
}

export type AnonymousMessage = Readonly<{ id: string; role: "USER" | "ASSISTANT"; content: string; createdAt: Date }>;

/** Messages of this session's conversation, oldest first. Empty when the session is gone or expired. */
export async function getAnonymousMessages(db: AiDb, principal: AnonymousPrincipal, now: Date): Promise<AnonymousMessage[]> {
  return db.aiAnonMessage.findMany({
    where: { sessionId: principal.sessionId, session: { expiresAt: { gt: now } } },
    orderBy: { seq: "asc" },
    take: AI_LIMITS.maxAnonymousMessages,
    select: { id: true, role: true, content: true, createdAt: true },
  });
}

/** The most recent messages (bounded by count and characters) used as model context, oldest first. */
export async function loadAnonymousHistoryWindow(db: AiDb, principal: AnonymousPrincipal, now: Date): Promise<Array<{ role: "USER" | "ASSISTANT"; content: string }>> {
  const rows = await db.aiAnonMessage.findMany({
    where: { sessionId: principal.sessionId, session: { expiresAt: { gt: now } } },
    orderBy: { seq: "desc" },
    take: AI_LIMITS.historyWindowMessages,
    select: { role: true, content: true },
  });
  const kept: Array<{ role: "USER" | "ASSISTANT"; content: string }> = [];
  let chars = 0;
  for (const row of rows) {
    if (chars + row.content.length > AI_LIMITS.historyWindowChars && kept.length > 0) break;
    chars += row.content.length;
    kept.push(row);
  }
  return kept.reverse();
}

/** Message count of a live session, or null when the session is gone or expired. */
export async function anonymousMessageCount(db: AiDb, principal: AnonymousPrincipal, now: Date): Promise<number | null> {
  const row = await db.aiAnonSession.findFirst({ where: { id: principal.sessionId, expiresAt: { gt: now } }, select: { messageCount: true } });
  return row ? row.messageCount : null;
}

export type PersistAnonymousTurnResult =
  | { ok: true; assistantMessageId: string; assistantCreatedAt: Date }
  | { ok: false; reason: "not_found" | "conversation_full" };

/** Persist one completed turn atomically. Nothing is stored for a failed turn. Sequence numbers come from an atomic increment. */
export async function persistAnonymousTurn(
  db: AiDb,
  principal: AnonymousPrincipal,
  args: { userText: string; assistantText: string; now: Date },
): Promise<PersistAnonymousTurnResult> {
  return db.$transaction(async (tx) => {
    const updated = await tx.aiAnonSession.updateMany({
      where: { id: principal.sessionId, expiresAt: { gt: args.now }, messageCount: { lte: AI_LIMITS.maxAnonymousMessages - 2 } },
      data: { messageCount: { increment: 2 } },
    });
    if (updated.count !== 1) {
      const live = await tx.aiAnonSession.findFirst({ where: { id: principal.sessionId, expiresAt: { gt: args.now } }, select: { id: true } });
      return { ok: false, reason: live ? "conversation_full" : "not_found" } as const;
    }
    const row = await tx.aiAnonSession.findFirstOrThrow({ where: { id: principal.sessionId }, select: { messageCount: true } });
    const lastSeq = row.messageCount;
    await tx.aiAnonMessage.create({ data: { sessionId: principal.sessionId, seq: lastSeq - 1, role: "USER", content: args.userText, createdAt: args.now }, select: { id: true } });
    const assistant = await tx.aiAnonMessage.create({
      data: { sessionId: principal.sessionId, seq: lastSeq, role: "ASSISTANT", content: args.assistantText, createdAt: args.now },
      select: { id: true, createdAt: true },
    });
    return { ok: true, assistantMessageId: assistant.id, assistantCreatedAt: assistant.createdAt } as const;
  });
}

/**
 * Erase the visitor's own session and history now (the "delete my chat" action). Quota reservations are NOT deleted on purpose:
 * erasing a conversation must not refund the quota it consumed.
 */
export async function deleteAnonymousSession(db: AiDb, principal: AnonymousPrincipal): Promise<boolean> {
  const result = await db.aiAnonSession.deleteMany({ where: { id: principal.sessionId } });
  return result.count === 1;
}

/** Retention: delete expired sessions (messages cascade). Called by `purgeExpiredAiData`. */
export async function purgeExpiredAnonymousSessions(db: AiDb, now: Date): Promise<number> {
  const result = await db.aiAnonSession.deleteMany({ where: { expiresAt: { lte: now } } });
  return result.count;
}
