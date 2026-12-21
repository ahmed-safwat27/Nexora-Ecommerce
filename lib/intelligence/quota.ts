import { ASSISTANT_DB, type AnonymousPrincipal, type Principal } from "./types";
import type { AiDb } from "./usage";

/**
 * Track B / AI-1.1: atomic daily quota enforcement.
 *
 * WHY THIS EXISTS. AI-1 counted `AiUsageRecord` rows before the provider call and wrote the row after it. That is a
 * check-then-act race (concurrent requests, on one instance or many, all saw the same count), it depended on a best-effort
 * log write, and it checked once per turn although a turn can make several provider calls. Reproduced and fixed in AI-1.1
 * (see CHECKPOINT_AI1_1.md).
 *
 * THE RULE (accounting contract).
 *   - Every provider call ATTEMPT consumes exactly one slot, reserved BEFORE the call. A tool-using turn that makes three
 *     provider calls consumes three slots.
 *   - A slot is never refunded: success, provider error, timeout, malformed response and a crash between reservation and call
 *     all cost one slot. Failed calls are billable or abusive often enough that refunding would reopen the hole, and it keeps
 *     the rule trivially auditable: provider calls <= reservations, always.
 *   - A slot ages out of the rolling window 24 hours after it was reserved (and the row is purged later by
 *     `purgeExpiredAiData`). Nothing can leak permanently.
 *   - Two scopes are enforced together: per user and per assistant (`perUserDaily`), and platform-wide (`platformDaily`).
 *   - Enforcement reads ONLY this ledger. It never reads `AiUsageRecord`, which stays a best-effort audit log with a
 *     different purpose (cost and diagnostics); a failed audit write cannot change quota enforcement.
 *   - If the reservation itself fails (database error, lock timeout) the caller must NOT call the provider (fail closed).
 *
 * WHY IT IS ATOMIC AND SHARED ACROSS INSTANCES. Count-then-insert is only safe if no other reservation can run between the
 * count and the insert. Both steps run in one transaction that first takes a PostgreSQL transaction-level advisory lock on a
 * fixed key. `pg_advisory_xact_lock` blocks until every other holder (any connection, any application instance, any process
 * using this database) has committed or rolled back, so reservations are serialized by the database itself. It is released
 * automatically at COMMIT/ROLLBACK/connection loss, so a crashed instance cannot leave it held; `lock_timeout` bounds the wait.
 * Under READ COMMITTED each statement after the lock sees every previously committed reservation, which is exactly what is
 * needed. The critical section is two indexed counts and one insert (milliseconds) and is far shorter than a model call.
 * Trade-off, stated plainly: one lock serializes all reservations platform-wide. At the intended scale that is negligible; if
 * reservations ever approach hundreds per second, shard the lock by user and keep a separate bounded global counter.
 *
 * ORDERING REQUIREMENT. `lock_timeout` (4 s) MUST stay shorter than the transaction `timeout` (8 s). A statement blocked on the lock
 * cannot be cancelled by Prisma's transaction timeout alone (the rollback needs the same blocked connection), so without
 * `lock_timeout` a held lock would hang requests instead of failing them closed. Mutation-tested: removing it makes the
 * lock-timeout test hang.
 *
 * RAW SQL. The only raw statements are the two below (`SET LOCAL lock_timeout`, `pg_advisory_xact_lock`), they take no
 * parameters and no user input, and they live only in this module (a guard test forbids raw SQL anywhere else in the core,
 * and in any tool module in particular).
 *
 * WINDOW BOUNDS. The window is `reservedAt >= now - 24h` with the lower bound inclusive and NO upper bound, on purpose: a reservation
 * stamped a few seconds in the future by an instance whose clock runs fast must still count (excluding it could only undercount).
 *
 * CLOCK. The window bound and the stored timestamp use the application clock supplied by the caller (testable); skew between
 * instances is seconds against a 24-hour window and is not a meaningful quota error.
 */

export const AI_QUOTA_WINDOW_MS = 86_400_000;
/** Reservation rows older than this are deleted by retention (twice the window; enforcement only reads the last 24 h). */
export const AI_QUOTA_RETENTION_MS = 2 * AI_QUOTA_WINDOW_MS;

export type QuotaLimits = Readonly<{ perUserDaily: number; platformDaily: number }>;

/** `scope` is for server-side logging and tests only; it is never sent to a client. */
export type QuotaDecision =
  | Readonly<{ granted: true; reservationId: string }>
  | Readonly<{ granted: false; scope: "user" | "platform" }>;

/**
 * Atomically reserve one provider-call slot. Resolves with a decision; REJECTS on any infrastructure failure, which the
 * caller must treat as "do not call the provider".
 */
export async function reserveModelCall(db: AiDb, principal: Principal, limits: QuotaLimits, now: Date): Promise<QuotaDecision> {
  const assistant = ASSISTANT_DB[principal.assistant];
  const since = new Date(now.getTime() - AI_QUOTA_WINDOW_MS);

  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '4s'`;
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended('nexora:ai:quota', 0))::text AS locked`;

      const userCount = await tx.aiQuotaReservation.count({ where: { userId: principal.userId, assistant, reservedAt: { gte: since } } });
      if (userCount >= limits.perUserDaily) return { granted: false, scope: "user" } as const;

      const platformCount = await tx.aiQuotaReservation.count({ where: { reservedAt: { gte: since } } });
      if (platformCount >= limits.platformDaily) return { granted: false, scope: "platform" } as const;

      const row = await tx.aiQuotaReservation.create({
        data: { assistant, userId: principal.userId, reservedAt: now },
        select: { id: true },
      });
      return { granted: true, reservationId: row.id } as const;
    },
    { maxWait: 5_000, timeout: 8_000 },
  );
}

/** Reservations inside the rolling window, for tests and operational reporting. Not used by enforcement. */
export async function countReservations(
  db: Pick<AiDb, "aiQuotaReservation">,
  args: { since: Date; userId?: string; assistant?: Principal["assistant"] },
): Promise<number> {
  return db.aiQuotaReservation.count({
    where: {
      reservedAt: { gte: args.since },
      ...(args.userId ? { userId: args.userId } : {}),
      ...(args.assistant ? { assistant: ASSISTANT_DB[args.assistant] } : {}),
    },
  });
}

/**
 * AI-2: limits for an anonymous session. `perSessionDaily` is a FAIRNESS limit (a visitor can discard the cookie and obtain a fresh
 * session), so the control that actually bounds anonymous cost is `anonymousPlatformDaily`: every anonymous session together can never
 * use more than that, and it is validated to be strictly below `platformDaily` so anonymous abuse cannot starve signed-in customers.
 */
export type AnonymousQuotaLimits = Readonly<{ perSessionDaily: number; anonymousPlatformDaily: number; platformDaily: number }>;

export type AnonymousQuotaDecision =
  | Readonly<{ granted: true; reservationId: string }>
  | Readonly<{ granted: false; scope: "session" | "anonymous_platform" | "platform" }>;

/**
 * Atomically reserve one provider-call slot for an anonymous session. Same contract as `reserveModelCall` (same advisory lock, same
 * transaction timeouts, same fail-closed rule: a rejection means "do not call the provider"), with three checks in this order:
 * the session, all anonymous sessions together, then the platform as a whole (which includes signed-in usage).
 * `reserveModelCall` itself is unchanged, so authenticated semantics are exactly those of AI-1.1.
 */
export async function reserveAnonymousModelCall(db: AiDb, principal: AnonymousPrincipal, limits: AnonymousQuotaLimits, now: Date): Promise<AnonymousQuotaDecision> {
  const since = new Date(now.getTime() - AI_QUOTA_WINDOW_MS);

  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '4s'`;
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended('nexora:ai:quota', 0))::text AS locked`;

      const sessionCount = await tx.aiQuotaReservation.count({ where: { userId: principal.sessionId, anonymous: true, assistant: "CUSTOMER", reservedAt: { gte: since } } });
      if (sessionCount >= limits.perSessionDaily) return { granted: false, scope: "session" } as const;

      const anonymousCount = await tx.aiQuotaReservation.count({ where: { anonymous: true, reservedAt: { gte: since } } });
      if (anonymousCount >= limits.anonymousPlatformDaily) return { granted: false, scope: "anonymous_platform" } as const;

      const platformCount = await tx.aiQuotaReservation.count({ where: { reservedAt: { gte: since } } });
      if (platformCount >= limits.platformDaily) return { granted: false, scope: "platform" } as const;

      const row = await tx.aiQuotaReservation.create({
        data: { assistant: "CUSTOMER", userId: principal.sessionId, anonymous: true, reservedAt: now },
        select: { id: true },
      });
      return { granted: true, reservationId: row.id } as const;
    },
    { maxWait: 5_000, timeout: 8_000 },
  );
}

/**
 * AI-2: create an anonymous session row under its own advisory lock, so the cap on unexpired sessions holds under concurrency.
 * It lives here because this module is the only place raw SQL is allowed (pinned by tests/intelligence-guards.test.ts). The lock
 * is different from the quota lock and the two are never held together, so they cannot deadlock. Returns null when at capacity.
 */
export async function insertAnonymousSession(
  db: AiDb,
  args: { tokenHash: string; now: Date; expiresAt: Date; maxActiveSessions: number },
): Promise<{ id: string } | null> {
  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '4s'`;
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended('nexora:ai:anon-session', 0))::text AS locked`;
      const active = await tx.aiAnonSession.count({ where: { expiresAt: { gt: args.now } } });
      if (active >= args.maxActiveSessions) return null;
      return tx.aiAnonSession.create({ data: { tokenHash: args.tokenHash, createdAt: args.now, expiresAt: args.expiresAt }, select: { id: true } });
    },
    { maxWait: 5_000, timeout: 8_000 },
  );
}
