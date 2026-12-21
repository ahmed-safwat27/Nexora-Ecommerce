import { consumeRateLimit, type RateLimitConfig, type RateLimitResult } from "@/lib/rate-limit";

/**
 * Track B / AI-1: rate-limit abstraction.
 *
 * The existing limiter (`lib/rate-limit.ts`) is synchronous, in-memory and per instance, and states that itself.
 * Intelligence code depends on this ASYNC interface instead, so a shared-store implementation (Postgres counter,
 * Redis, a platform primitive) can replace the adapter without touching the pipeline. No shared store is added in
 * AI-1 (no Redis, no new dependency); until one exists the effective per-user limit is `max x instances`.
 *
 * What does NOT depend on this adapter: the DAILY quotas. Since AI-1.1 they are enforced by an atomic reservation ledger in
 * PostgreSQL (`quota.ts`), shared by every instance, and are completely independent of this per-minute limiter (which may be
 * absent, permissive or per-instance without weakening the daily limits).
 *
 * Fail-open caveat (inherited, documented): `consumeRateLimit` fails open on an internal error; the daily quota ledger is the
 * backstop.
 */
export interface AiRateLimiter {
  consume(key: string, config: RateLimitConfig): Promise<RateLimitResult>;
}

export function createInMemoryRateLimiter(): AiRateLimiter {
  return {
    async consume(key, config) {
      return consumeRateLimit(key, config);
    },
  };
}

/** Per-user chat limits per assistant. Kept here (not in `RATE_LIMITS`) so Track A edits to that file cannot conflict. */
export const AI_RATE_LIMITS = {
  CHAT_CUSTOMER_PER_USER: { windowMs: 60_000, max: 12, blockMs: 60_000 } satisfies RateLimitConfig,
  CHAT_ADMIN_PER_USER: { windowMs: 60_000, max: 30, blockMs: 60_000 } satisfies RateLimitConfig,
  READ_PER_USER: { windowMs: 60_000, max: 60 } satisfies RateLimitConfig,
  // AI-2 anonymous visitors. Keyed by a hash of the best-effort client address and by session. In-memory and per instance, and the
  // address header is client-influenced: these are a courtesy layer. The DB-backed anonymous quotas (quota.ts) are the real limit.
  ANON_SESSION_CREATE_PER_CLIENT: { windowMs: 3_600_000, max: 6, blockMs: 3_600_000 } satisfies RateLimitConfig,
  ANON_CHAT_PER_CLIENT: { windowMs: 60_000, max: 12, blockMs: 60_000 } satisfies RateLimitConfig,
  ANON_READ_PER_CLIENT: { windowMs: 60_000, max: 60 } satisfies RateLimitConfig,
} as const;

export type { RateLimitConfig, RateLimitResult };
