import { headers } from "next/headers";

// Deliberately no `import "server-only"` guard here (unlike lib/env.ts,
// lib/prisma.ts, etc.): `next/headers` already cannot be imported from a
// Client Component, and the pure `consumeRateLimit` logic below has no
// server-only dependency at all — keeping it free of the guard is what
// lets it run under the plain Node test runner (see tests/rate-limit.test.ts),
// matching lib/catalog-utils.ts's convention of keeping test-covered pure
// logic unencumbered by that marker.

/**
 * In-memory rate limiting for a single-instance deployment.
 *
 * This is intentionally NOT backed by Redis or any shared store: Nexora
 * currently runs as a single Node.js instance, and a local `Map` is the
 * smallest correct implementation for that deployment model (see the
 * Phase 2 brief — Redis is a later architectural decision for
 * distributed/shared rate limiting, not something to introduce here).
 *
 * If Nexora is ever deployed across multiple instances (horizontal
 * scaling, serverless with concurrent isolates), each instance will keep
 * its own counters, and the effective limit becomes
 * `max * number_of_instances`. That's a real limitation, but a fail-open
 * one: it degrades to "somewhat higher effective limits," not to an
 * outage or a security bypass of any check other than rate limiting
 * itself. Revisit with a shared store (Redis, or a Postgres-backed
 * counter) if/when multi-instance deployment happens.
 *
 * Every limiter here fails OPEN on internal error (never throws out of
 * `consumeRateLimit`), so a bug in this module can't take down
 * authentication or checkout.
 */

type Bucket = {
  /** Count of requests in the current window. */
  count: number;
  /** When the current counting window resets. */
  resetAt: number;
  /** If set and in the future, the key is blocked until this time regardless of count. */
  blockedUntil?: number;
};

const buckets = new Map<string, Bucket>();

// Hard ceiling on tracked keys so an attacker spraying unique IPs/emails
// can't grow this map without bound. When we hit it, sweep expired
// entries; if we're still over budget, fall back to allowing the request
// (fail open) rather than let memory grow unbounded or reject legitimate
// traffic due to an unrelated key's presence.
const MAX_TRACKED_KEYS = 50_000;

function sweepExpired(now: number) {
  for (const [key, bucket] of buckets) {
    const stillBlocked = bucket.blockedUntil !== undefined && bucket.blockedUntil > now;
    const stillCounting = bucket.resetAt > now;
    if (!stillBlocked && !stillCounting) buckets.delete(key);
  }
}

export type RateLimitConfig = {
  /** Length of the counting window, in milliseconds. */
  windowMs: number;
  /** Max requests allowed per window before the key is throttled. */
  max: number;
  /**
   * If set, once `max` is exceeded the key is blocked for this long
   * (independent of the counting window) — a short, temporary backoff,
   * never a permanent lockout. Omit for a plain sliding-window limiter
   * with no extra penalty.
   */
  blockMs?: number;
};

export type RateLimitResult =
  | { allowed: true }
  | { allowed: false; retryAfterSeconds: number };

/**
 * Consume one request against `key` under `config`. Safe to call on every
 * request; never throws.
 */
export function consumeRateLimit(key: string, config: RateLimitConfig): RateLimitResult {
  try {
    const now = Date.now();

    if (buckets.size > MAX_TRACKED_KEYS) {
      sweepExpired(now);
      if (buckets.size > MAX_TRACKED_KEYS) {
        // Still over budget after sweeping — fail open rather than reject
        // traffic based on unrelated keys filling the table.
        return { allowed: true };
      }
    }

    let bucket = buckets.get(key);

    if (bucket?.blockedUntil !== undefined && bucket.blockedUntil > now) {
      return { allowed: false, retryAfterSeconds: Math.ceil((bucket.blockedUntil - now) / 1000) };
    }

    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + config.windowMs };
    }

    bucket.count += 1;

    if (bucket.count > config.max) {
      if (config.blockMs) bucket.blockedUntil = now + config.blockMs;
      buckets.set(key, bucket);
      const until = bucket.blockedUntil ?? bucket.resetAt;
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((until - now) / 1000)) };
    }

    buckets.set(key, bucket);
    return { allowed: true };
  } catch {
    // Never let a rate-limiter bug block real traffic.
    return { allowed: true };
  }
}

/** Test-only: clears all tracked buckets so tests don't leak state across cases. */
export function __resetRateLimitsForTests(): void {
  buckets.clear();
}

/**
 * Best-effort client IP for rate-limit keying. Not authentication-grade
 * (headers are attacker-controlled if there's no trusted reverse proxy in
 * front of the app), but sufficient for throttling: an attacker who
 * spoofs `x-forwarded-for` just spreads their own attempts across more
 * buckets, at which point the email/account-based limiter below is the
 * backstop for credential-stuffing specifically.
 */
export async function getClientIp(): Promise<string> {
  const requestHeaders = await headers();
  const forwardedFor = requestHeaders.get("x-forwarded-for");
  if (forwardedFor) {
    const first = forwardedFor.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = requestHeaders.get("x-real-ip");
  if (realIp) return realIp.trim();
  return "unknown";
}

/** Shared category limits. Kept in one place so limits are easy to audit. */
export const RATE_LIMITS = {
  // Login: IP-based (catches distributed/scripted flooding from one
  // source) and email-based (catches credential stuffing that rotates
  // source IPs but targets a fixed list of accounts). Neither escalates
  // to a permanent lockout — both are short, resettable backoffs, so an
  // attacker who only knows a victim's email can't lock that victim out
  // of their own account indefinitely.
  LOGIN_PER_IP: { windowMs: 10 * 60_000, max: 30, blockMs: 10 * 60_000 } satisfies RateLimitConfig,
  LOGIN_PER_EMAIL: { windowMs: 10 * 60_000, max: 8, blockMs: 15 * 60_000 } satisfies RateLimitConfig,

  // Registration: IP-based only (there's no existing account to key on).
  // Generous enough for shared IPs (offices, campuses, carrier-grade NAT)
  // while still bounding mass account-creation scripts.
  SIGNUP_PER_IP: { windowMs: 60 * 60_000, max: 8, blockMs: 30 * 60_000 } satisfies RateLimitConfig,

  // Search: cheap per-request but DB-backed and unauthenticated, so it's
  // the most exposed "expensive public endpoint." Generous limit sized
  // for real instant-search usage (debounced keystrokes), not scraping.
  SEARCH_PER_IP: { windowMs: 60_000, max: 90 } satisfies RateLimitConfig,

  // Language switch: anonymous and DB-free (it only sets a validated cookie), so a
  // small per-IP bound is enough. Far above any real use of a language toggle.
  LOCALE_PER_IP: { windowMs: 60_000, max: 30 } satisfies RateLimitConfig,

  // Support messages: authenticated, so keyed by user ID rather than IP.
  // Bounds one customer flooding their own conversation (and, downstream,
  // the Admin unread counters / inbox).
  SUPPORT_MESSAGE_PER_USER: { windowMs: 60_000, max: 10, blockMs: 5 * 60_000 } satisfies RateLimitConfig,

  // Support (Phase 8). All keyed by user ID (never by forwarded headers). In-memory and per-instance like every limiter in this file:
  // with several instances each one counts separately, so the effective ceiling is max x instances (documented in docs/customer-support.md).
  // New conversations are the scarcest resource (each one lands in the shared inbox and notifies every administrator).
  SUPPORT_CREATE_PER_USER: { windowMs: 60 * 60_000, max: 5, blockMs: 15 * 60_000 } satisfies RateLimitConfig,
  SUPPORT_ADMIN_MESSAGE_PER_USER: { windowMs: 60_000, max: 30, blockMs: 60_000 } satisfies RateLimitConfig,
  SUPPORT_STATUS_PER_USER: { windowMs: 60_000, max: 30, blockMs: 60_000 } satisfies RateLimitConfig,
  // Mark-read (customer and admin): one cheap conditional UPDATE, sent when a thread is opened or new messages arrive.
  SUPPORT_READ_PER_USER: { windowMs: 60_000, max: 120, blockMs: 30_000 } satisfies RateLimitConfig,

  // Notifications (Phase 7): authenticated, keyed by user ID and audience. Reads cover the badge poll (one cheap count per
  // minute per open tab) plus list opens and "load more"; writes cover mark-read and mark-all-read. Both are far above real use
  // and exist to bound a script or a runaway client loop, with a short block so a legitimate user recovers quickly.
  NOTIFICATIONS_READ_PER_USER: { windowMs: 60_000, max: 120, blockMs: 30_000 } satisfies RateLimitConfig,
  NOTIFICATIONS_WRITE_PER_USER: { windowMs: 60_000, max: 60, blockMs: 30_000 } satisfies RateLimitConfig,
} as const;
