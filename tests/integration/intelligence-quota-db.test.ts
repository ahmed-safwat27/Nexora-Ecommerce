import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import type { PrismaClient } from "../../lib/generated/prisma/client";
import { FakeProvider } from "../../lib/intelligence/provider/fake";
import { reserveModelCall } from "../../lib/intelligence/quota";
import { purgeExpiredAiData } from "../../lib/intelligence/retention";
import { mintPrincipal } from "../../lib/intelligence/types";
import type { AiDb } from "../../lib/intelligence/usage";
import { enabledConfig } from "../helpers/intelligence";
import {
  CallCounter, applyMigrationToSchema, createInstance, createPrivateSchema, createUsers, depsFor, dropSchema,
  slowScript, summarize, sendChat, toolThenAnswerScript, type Instance,
} from "../helpers/quota-harness";

/**
 * Track B / AI-1.1: database-backed CONCURRENCY tests for atomic daily quota enforcement.
 *
 * Everything runs against real PostgreSQL in a private schema (so platform-wide counts start from a known state), through the
 * real HTTP handlers and orchestrator, with three independent application instances (separate connection pools = separate
 * database sessions, separate rate limiters, separate provider objects), plus one test with real separate Node processes.
 * The central assertion is always the same: the number of PROVIDER CALLS that actually happened can never exceed the slots
 * that were available, however the requests interleave.
 */
const url = process.env.TEST_DATABASE_URL;
const DAY = 86_400_000;

describe("atomic daily quota enforcement under concurrency (PostgreSQL)", { skip: !url }, () => {
  let schema = "";
  let inst: Instance[] = [];
  let db: PrismaClient;
  const counters: Array<{ readonly total: number }> = [];
  const track = <T extends { readonly total: number }>(counter: T): T => { counters.push(counter); return counter; };
  const providerCounter = (provider: FakeProvider) => track({ get total() { return provider.requests.length; } });
  const cfg = (extra: Record<string, string> = {}) => enabledConfig(extra);
  const windowStart = () => new Date(Date.now() - DAY);
  const reservationsOf = (userId: string) => db.aiQuotaReservation.count({ where: { userId } });
  const modelRowsOf = (userId: string) => db.aiUsageRecord.count({ where: { userId, kind: "MODEL_CALL" } });

  before(async () => {
    schema = await createPrivateSchema(url!);
    inst = await Promise.all([createInstance(url!, schema), createInstance(url!, schema), createInstance(url!, schema)]);
    db = inst[0].prisma;
  });
  after(async () => {
    await Promise.all(inst.map((i) => i.close()));
    if (schema) await dropSchema(url!, schema);
  });

  it("two simultaneous requests compete for ONE remaining user slot: exactly one reaches the provider (12 trials)", async () => {
    for (let trial = 0; trial < 12; trial += 1) {
      const [userId] = await createUsers(db, 1);
      const counter = track(new CallCounter());
      const config = cfg({ NEXORA_AI_DAILY_CALLS_CUSTOMER: "2" });
      const makeA = depsFor(inst[0], new FakeProvider({ script: slowScript(counter, 80) }), config);
      const makeB = depsFor(inst[1], new FakeProvider({ script: slowScript(counter, 80) }), config);
      assert.equal((await sendChat(makeA(userId))).status, 200, "first request consumes the first slot");
      const results = summarize(await Promise.all([sendChat(makeA(userId)), sendChat(makeB(userId))]));
      assert.deepEqual(results, { ok: 1, limited: 1, other: [] }, `trial ${trial}`);
      assert.equal(counter.total, 2, `trial ${trial}: provider calls`);
      assert.equal(await reservationsOf(userId), 2);
    }
  });

  it("40 users on 3 instances race for the last 5 PLATFORM slots: exactly 5 provider calls", async () => {
    const base = await db.aiQuotaReservation.count({ where: { reservedAt: { gte: windowStart() } } });
    const users = await createUsers(db, 40);
    const counter = track(new CallCounter());
    const config = cfg({ NEXORA_AI_GLOBAL_DAILY_CALL_CEILING: String(base + 5) });
    const makers = inst.map((i) => depsFor(i, new FakeProvider({ script: slowScript(counter, 100) }), config));
    const results = summarize(await Promise.all(users.map((userId, index) => sendChat(makers[index % 3](userId)))));
    assert.deepEqual(results, { ok: 5, limited: 35, other: [] });
    assert.equal(counter.total, 5);
    assert.equal(await db.aiQuotaReservation.count({ where: { reservedAt: { gte: windowStart() } } }), base + 5);
    assert.equal(await db.aiQuotaReservation.count({ where: { userId: { in: users } } }), 5);
  });

  it("one user, 30 concurrent requests over 3 instances with permissive per-minute limiters: exactly 5 provider calls", async () => {
    const [userId] = await createUsers(db, 1);
    const counter = track(new CallCounter());
    const config = cfg({ NEXORA_AI_DAILY_CALLS_CUSTOMER: "5" });
    const makers = inst.map((i) => depsFor(i, new FakeProvider({ script: slowScript(counter, 100) }), config));
    const results = summarize(await Promise.all(Array.from({ length: 30 }, (_, index) => sendChat(makers[index % 3](userId)))));
    assert.deepEqual(results, { ok: 5, limited: 25, other: [] });
    assert.equal(counter.total, 5);
    assert.equal(await reservationsOf(userId), 5);
  });

  it("REAL separate processes (own module state, own in-memory limiter, own pool) share the daily quota: 24 requests, 5 slots, 5 provider calls", async () => {
    const [userId] = await createUsers(db, 1);
    const root = join(__dirname, "../..");
    const run = () =>
      new Promise<{ providerCalls: number; statuses: number[] }>((resolve, reject) => {
        const child = spawn(process.execPath, [join(root, "node_modules/tsx/dist/cli.mjs"), join(root, "tests/helpers/quota-worker.ts")], {
          cwd: root,
          env: { ...process.env, QUOTA_DB_URL: url, QUOTA_SCHEMA: schema, QUOTA_USER_ID: userId, QUOTA_REQUESTS: "8", QUOTA_DAILY: "5" },
        });
        let out = "";
        let err = "";
        child.stdout.on("data", (chunk) => { out += chunk; });
        child.stderr.on("data", (chunk) => { err += chunk; });
        child.on("close", (code) => {
          if (code !== 0) return reject(new Error(`worker exited ${code}: ${err.slice(0, 400)}`));
          resolve(JSON.parse(out.trim().split("\n").pop()!));
        });
      });
    const outcomes = await Promise.all([run(), run(), run()]);
    const calls = outcomes.reduce((sum, o) => sum + o.providerCalls, 0);
    const all = outcomes.flatMap((o) => o.statuses);
    track({ total: calls });
    assert.equal(calls, 5);
    assert.equal(all.filter((s) => s === 200).length, 5);
    assert.equal(all.filter((s) => s === 429).length, 19);
    assert.equal(await reservationsOf(userId), 5);
  });

  it("a FAILED usage insert cannot loosen the quota (sequential and concurrent), and answers still succeed", async () => {
    const failingUsage = (instance: Instance) =>
      new Proxy(instance.prisma, {
        get(target, key) {
          if (key === "aiUsageRecord") return new Proxy(target.aiUsageRecord, { get: (model, method) => (method === "create" ? async () => { throw new Error("disk full"); } : (model as never)[method]) });
          const value = (target as never)[key];
          return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
        },
      }) as unknown as AiDb;
    const original = console.error;
    console.error = () => undefined;
    try {
      // sequential: quota 3, 6 requests
      const [sequentialUser] = await createUsers(db, 1);
      const sequentialCounter = track(new CallCounter());
      const config = cfg({ NEXORA_AI_DAILY_CALLS_CUSTOMER: "3" });
      const make = depsFor(inst[0], new FakeProvider({ script: slowScript(sequentialCounter, 1) }), config, failingUsage(inst[0]));
      const statuses: number[] = [];
      for (let i = 0; i < 6; i += 1) statuses.push((await sendChat(make(sequentialUser))).status);
      assert.deepEqual(statuses, [200, 200, 200, 429, 429, 429]);
      assert.equal(sequentialCounter.total, 3);
      assert.equal(await reservationsOf(sequentialUser), 3);
      assert.equal(await modelRowsOf(sequentialUser), 0, "every audit write really failed");

      // concurrent across 3 failing instances: quota 3, 12 requests
      const [concurrentUser] = await createUsers(db, 1);
      const concurrentCounter = track(new CallCounter());
      const makers = inst.map((i) => depsFor(i, new FakeProvider({ script: slowScript(concurrentCounter, 80) }), config, failingUsage(i)));
      const results = summarize(await Promise.all(Array.from({ length: 12 }, (_, i) => sendChat(makers[i % 3](concurrentUser)))));
      assert.deepEqual(results, { ok: 3, limited: 9, other: [] });
      assert.equal(concurrentCounter.total, 3);
      assert.equal(await reservationsOf(concurrentUser), 3);
      assert.equal(await modelRowsOf(concurrentUser), 0);
    } finally {
      console.error = original;
    }
  });

  it("provider errors and timeouts each consume exactly one slot; the next request is rejected before the provider", async () => {
    const [userId] = await createUsers(db, 1);
    const provider = new FakeProvider(); // directive-driven default behavior
    const counter = track({ get total() { return provider.requests.length; } });
    const config = cfg({ NEXORA_AI_DAILY_CALLS_CUSTOMER: "4", NEXORA_AI_PROVIDER_TIMEOUT_MS: "1000" });
    const make = depsFor(inst[0], provider, config);
    const original = console.error;
    console.error = () => undefined;
    const statuses: number[] = [];
    try {
      for (const message of ["[[error:unavailable]]", "[[hang]]", "all good", "[[error:auth]]"]) statuses.push((await sendChat(make(userId), "customer", message)).status);
    } finally {
      console.error = original;
    }
    assert.deepEqual(statuses, [503, 504, 200, 502]);
    assert.equal(counter.total, 4);
    assert.equal(await reservationsOf(userId), 4, "error, timeout, success and error all cost one slot each");
    const rows = await db.aiUsageRecord.findMany({ where: { userId, kind: "MODEL_CALL" }, orderBy: { createdAt: "asc" } });
    assert.deepEqual(rows.map((r) => r.outcome), ["PROVIDER_ERROR", "PROVIDER_TIMEOUT", "SUCCESS", "PROVIDER_ERROR"]);

    const rejected = await sendChat(make(userId), "customer", "one more");
    assert.equal(rejected.status, 429);
    assert.equal(counter.total, 4, "rejected before the provider was invoked");
    assert.equal(await reservationsOf(userId), 4, "a denied request reserves nothing");
    assert.equal(await modelRowsOf(userId), 4, "a denied request writes no usage row");
  });

  it("a successful request reaching the boundary: later requests are rejected before the provider and cost nothing", async () => {
    const [userId] = await createUsers(db, 1);
    const provider = new FakeProvider();
    const counter = providerCounter(provider);
    const make = depsFor(inst[2], provider, cfg({ NEXORA_AI_DAILY_CALLS_CUSTOMER: "3" }));
    for (let i = 0; i < 3; i += 1) assert.equal((await sendChat(make(userId), "customer", `ok ${i}`)).status, 200);
    for (let i = 0; i < 4; i += 1) assert.equal((await sendChat(make(userId), "customer", `late ${i}`)).status, 429);
    assert.equal(counter.total, 3);
    assert.equal(await reservationsOf(userId), 3);
    assert.equal(await modelRowsOf(userId), 3);
  });

  it("quota is per user AND per assistant: exhausting one assistant does not touch the other, nor another user", async () => {
    const [adminId, otherId] = [(await createUsers(db, 1, "ADMIN"))[0], (await createUsers(db, 1))[0]];
    const provider = new FakeProvider();
    providerCounter(provider);
    const make = depsFor(inst[0], provider, cfg({ NEXORA_AI_DAILY_CALLS_CUSTOMER: "1", NEXORA_AI_DAILY_CALLS_ADMIN: "2" }));
    assert.equal((await sendChat(make(adminId), "customer", "a")).status, 200);
    assert.equal((await sendChat(make(adminId), "customer", "b")).status, 429, "customer slot used up");
    assert.equal((await sendChat(make(adminId), "admin", "c")).status, 200, "the admin assistant has its own bucket");
    assert.equal((await sendChat(make(adminId), "admin", "d")).status, 200);
    assert.equal((await sendChat(make(adminId), "admin", "e")).status, 429);
    assert.equal((await sendChat(make(otherId), "customer", "f")).status, 200, "another user is unaffected");
  });

  it("a tool-using turn consumes one slot per provider call; exhaustion mid-turn stops the turn and stores nothing", async () => {
    // (a) two provider calls in one turn -> two slots
    const [userA] = await createUsers(db, 1);
    const counterA = track(new CallCounter());
    const makeA = depsFor(inst[0], new FakeProvider({ script: toolThenAnswerScript(counterA) }), cfg({ NEXORA_AI_DAILY_CALLS_CUSTOMER: "2" }));
    assert.equal((await sendChat(makeA(userA))).status, 200);
    assert.equal(counterA.total, 2);
    assert.equal(await reservationsOf(userA), 2);
    assert.equal((await sendChat(makeA(userA))).status, 429);
    assert.equal(counterA.total, 2);

    // (b) one slot used, then a two-call turn: the SECOND call is refused, the turn fails, nothing is persisted
    const [userB] = await createUsers(db, 1);
    const plain = new FakeProvider();
    const counterPlain = providerCounter(plain);
    const config = cfg({ NEXORA_AI_DAILY_CALLS_CUSTOMER: "2" });
    assert.equal((await sendChat(depsFor(inst[0], plain, config)(userB), "customer", "first")).status, 200);
    const counterB = track(new CallCounter());
    const refused = await sendChat(depsFor(inst[1], new FakeProvider({ script: toolThenAnswerScript(counterB) }), config)(userB));
    assert.equal(refused.status, 429);
    assert.equal(counterB.total, 1, "only the first provider call of the turn was allowed");
    assert.equal(counterPlain.total, 1);
    assert.equal(await db.aiConversation.count({ where: { userId: userB } }), 1, "the failed turn stored nothing");
    assert.equal(await reservationsOf(userB), 2);

    // (c) the AI-1 defect: a model that loops on tools can no longer exceed the quota inside one turn
    const [userC] = await createUsers(db, 1);
    const counterC = track(new CallCounter());
    const looping = new FakeProvider({ script: async () => { counterC.record(); return { text: "", toolCalls: [{ id: "c", name: "getShippingPolicy", arguments: "{}" }], usage: { inputTokens: 1, outputTokens: 1 }, finishReason: "tool_calls" }; } });
    const loopResult = await sendChat(depsFor(inst[2], looping, cfg({ NEXORA_AI_DAILY_CALLS_CUSTOMER: "1", NEXORA_AI_MAX_TOOL_ROUNDS: "4" }))(userC));
    assert.equal(loopResult.status, 429);
    assert.equal(counterC.total, 1);
  });

  it("FAILS CLOSED when the ledger cannot be reached: 503, generic code, no provider call, nothing reserved", async () => {
    const [userId] = await createUsers(db, 1);
    const provider = new FakeProvider();
    const counter = providerCounter(provider);
    const brokenDb = new Proxy(inst[0].prisma, { get: (target, key) => (key === "$transaction" ? async () => { throw new Error("connection terminated unexpectedly"); } : ((target as never)[key] as unknown)) }) as unknown as AiDb;
    const original = console.error;
    console.error = () => undefined;
    let response: Response;
    try {
      response = await sendChat(depsFor(inst[0], provider, cfg(), brokenDb)(userId));
    } finally {
      console.error = original;
    }
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: { code: "provider_unavailable" } });
    assert.equal(counter.total, 0);
    assert.equal(await reservationsOf(userId), 0);
  });

  it("FAILS CLOSED when the lock cannot be taken in time (held elsewhere): lock_timeout, 503, no provider call; nothing leaks afterwards", async () => {
    const { Pool } = await import("pg");
    const holderPool = new Pool({ connectionString: url, max: 1 });
    const holder = await holderPool.connect();
    const [userId] = await createUsers(db, 1);
    const provider = new FakeProvider();
    const counter = providerCounter(provider);
    const make = depsFor(inst[0], provider, cfg());
    const original = console.error;
    console.error = () => undefined;
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT pg_advisory_xact_lock(hashtextextended('nexora:ai:quota', 0))");
      const started = Date.now();
      const blocked = await sendChat(make(userId));
      const waited = Date.now() - started;
      assert.equal(blocked.status, 503);
      assert.ok(waited >= 3_500 && waited < 7_500, `waited ${waited} ms (lock_timeout is 4 s)`);
      assert.equal(counter.total, 0);
      assert.equal(await reservationsOf(userId), 0);
    } finally {
      console.error = original;
      await holder.query("ROLLBACK");
      holder.release();
      await holderPool.end();
    }
    assert.equal((await sendChat(make(userId))).status, 200, "once the lock is free the same user proceeds");
    assert.equal(counter.total, 1);
    assert.equal(await reservationsOf(userId), 1);
  });

  it("NO DIVERGENCE: reservations equal provider calls exactly, and audit rows can only be fewer, never more", async () => {
    const providerCalls = counters.reduce((sum, c) => sum + c.total, 0);
    const reservations = await db.aiQuotaReservation.count();
    const modelRows = await db.aiUsageRecord.count({ where: { kind: "MODEL_CALL" } });
    assert.ok(providerCalls > 40, `sanity: ${providerCalls} provider calls were made in this file`);
    assert.equal(reservations, providerCalls, "every provider call has exactly one reservation and every reservation was used");
    assert.ok(modelRows <= reservations, `usage rows (${modelRows}) can be lost (they are an audit log) but never exceed reservations (${reservations})`);
    assert.ok(modelRows < reservations, "the failed-usage-write test really did lose audit rows while quotas stayed exact");
  });

  it("rolling 24-hour window: inclusive lower bound, ages out one slot at a time, buckets are independent", async () => {
    const [userId] = await createUsers(db, 1);
    const limits = { perUserDaily: 2, platformDaily: 1_000_000 };
    const T0 = new Date("2026-06-01T00:00:00.000Z");
    const at = (ms: number) => new Date(T0.getTime() + ms);
    const customer = mintPrincipal("customer", userId);
    const granted = async (when: Date, principal = customer) => (await reserveModelCall(db as unknown as AiDb, principal, limits, when)).granted;
    assert.equal(await granted(T0), true);
    assert.equal(await granted(at(3_600_000)), true);
    assert.equal(await granted(at(7_200_000)), false, "two inside the window: full");
    assert.equal(await granted(at(DAY)), false, "exactly 24 h later the first slot is still inside (inclusive bound)");
    assert.equal(await granted(at(DAY + 1)), true, "1 ms later the first slot has aged out");
    assert.equal(await granted(at(DAY + 2)), false);
    assert.equal(await granted(at(DAY + 3_600_001)), true, "the second slot aged out an hour later");
    assert.equal(await granted(at(7_200_000), mintPrincipal("admin", userId)), true, "the admin assistant bucket is separate");
    // platform scope
    const platform = { perUserDaily: 1_000, platformDaily: 2 };
    // Far in the future so that no real row of this test file falls inside the simulated window (the window has no upper bound by design).
    const P0 = new Date("2030-07-01T00:00:00.000Z");
    const [u1, u2, u3] = await createUsers(db, 3);
    const reserve = async (id: string, when: Date) => reserveModelCall(db as unknown as AiDb, mintPrincipal("customer", id), platform, when);
    assert.equal((await reserve(u1, P0)).granted, true);
    assert.equal((await reserve(u2, new Date(P0.getTime() + 1000))).granted, true);
    const denied = await reserve(u3, new Date(P0.getTime() + 2000));
    assert.deepEqual(denied, { granted: false, scope: "platform" });
    assert.equal((await reserve(u3, new Date(P0.getTime() + DAY + 500))).granted, true, "u1's slot aged out of the platform window");
    await db.aiQuotaReservation.deleteMany({ where: { OR: [{ reservedAt: { lt: new Date("2026-08-01T00:00:00.000Z") } }, { reservedAt: { gt: new Date("2029-01-01T00:00:00.000Z") } }] } });
  });

  it("a reservation stamped slightly in the FUTURE (an instance with a fast clock) still counts: skew can only make the quota stricter", async () => {
    const [userId] = await createUsers(db, 1);
    const limits = { perUserDaily: 1, platformDaily: 1_000_000 };
    const now = new Date("2031-03-01T12:00:00.000Z");
    const principal = mintPrincipal("customer", userId);
    assert.equal((await reserveModelCall(db as unknown as AiDb, principal, limits, new Date(now.getTime() + 10_000))).granted, true);
    assert.deepEqual(await reserveModelCall(db as unknown as AiDb, principal, limits, now), { granted: false, scope: "user" });
    await db.aiQuotaReservation.deleteMany({ where: { userId } });
  });

  it("retention purges reservations only after 48 hours and never touches ones the quota still needs", async () => {
    const [userId] = await createUsers(db, 1);
    const now = new Date();
    const mk = (hoursAgo: number) => db.aiQuotaReservation.create({ data: { assistant: "CUSTOMER", userId, reservedAt: new Date(now.getTime() - hoursAgo * 3_600_000) }, select: { id: true } });
    const [old, edge, recent] = [await mk(49), await mk(47), await mk(1)];
    const result = await purgeExpiredAiData(db as unknown as AiDb, { now, usageRetentionDays: 365 });
    assert.ok(result.reservationsDeleted >= 1);
    const left = (await db.aiQuotaReservation.findMany({ where: { userId }, select: { id: true } })).map((r) => r.id).sort();
    assert.deepEqual(left, [edge.id, recent.id].sort());
    assert.ok(!left.includes(old.id));
    await db.aiQuotaReservation.deleteMany({ where: { userId } });
  });
});

describe("AI-1.1 migration: the backfill keeps the quota window continuous (PostgreSQL)", { skip: !url }, () => {
  let schema = "";
  before(async () => {
    schema = await createPrivateSchema(url!, (name) => name <= "20261205090000_ai_foundation");
  });
  after(async () => {
    if (schema) await dropSchema(url!, schema);
  });

  it("copies exactly the last 24 hours of MODEL_CALL usage rows into the ledger, leaves history untouched, and the quota sees them at once", async () => {
    const { Pool } = await import("pg");
    const pool = new Pool({ connectionString: url, max: 1 });
    const client = await pool.connect();
    const userA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const userB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    try {
      await client.query(`SET search_path TO "${schema}"`);
      const insert = (kind: string, assistant: string, user: string, interval: string) =>
        client.query(`INSERT INTO "AiUsageRecord" ("kind","assistant","userId","providerId","outcome","latencyMs","createdAt") VALUES ($1::"AiUsageKind",$2::"AiAssistant",$3,'fake','SUCCESS',5, timezone('UTC', now()) - $4::interval)`, [kind, assistant, user, interval]);
      for (const interval of ["1 hour", "2 hours", "23 hours"]) await insert("MODEL_CALL", "CUSTOMER", userA, interval);
      await insert("MODEL_CALL", "ADMIN", userB, "3 hours");
      await insert("MODEL_CALL", "CUSTOMER", userA, "30 hours"); // outside the window: must NOT be copied
      await insert("TOOL_CALL", "CUSTOMER", userA, "1 hour"); // not a model call: must NOT be copied
      const before = (await client.query(`SELECT count(*)::int AS n FROM "AiUsageRecord"`)).rows[0].n;
      assert.equal(before, 6);
    } finally {
      client.release();
      await pool.end();
    }

    await applyMigrationToSchema(url!, schema, "20261206090000_ai_quota_reservations");
    // AI-2: the application's Prisma client always writes "AiQuotaReservation"."anonymous", so the AI-2 migration must be applied on top of
    // the populated AI-1.1 schema (application code and this migration ship together). This also proves it applies cleanly over backfilled rows.
    await applyMigrationToSchema(url!, schema, "20261213090000_ai_anonymous_sessions");

    const check = new Pool({ connectionString: url, max: 1 });
    const c2 = await check.connect();
    try {
      await c2.query(`SET search_path TO "${schema}"`);
      const rows = (await c2.query(`SELECT "userId","assistant"::text AS assistant, count(*)::int AS n FROM "AiQuotaReservation" GROUP BY 1,2 ORDER BY 1,2`)).rows;
      assert.deepEqual(rows, [{ userId: userA, assistant: "CUSTOMER", n: 3 }, { userId: userB, assistant: "ADMIN", n: 1 }]);
      const mismatched = (await c2.query(`SELECT count(*)::int AS n FROM "AiQuotaReservation" r WHERE NOT EXISTS (SELECT 1 FROM "AiUsageRecord" u WHERE u."kind"='MODEL_CALL' AND u."userId"=r."userId" AND u."assistant"=r."assistant" AND u."createdAt"=r."reservedAt")`)).rows[0].n;
      assert.equal(mismatched, 0, "every copied reservation keeps the original timestamp");
      assert.equal((await c2.query(`SELECT count(*)::int AS n FROM "AiUsageRecord"`)).rows[0].n, 6, "usage history untouched");
      assert.equal((await c2.query(`SELECT count(*)::int AS n FROM "AiQuotaReservation" WHERE "anonymous"`)).rows[0].n, 0, "AI-2: backfilled AI-1.1 rows default to anonymous = false");
    } finally {
      c2.release();
      await check.end();
    }

    const instance = await createInstance(url!, schema);
    try {
      const decision = await reserveModelCall(instance.prisma as unknown as AiDb, mintPrincipal("customer", userA), { perUserDaily: 3, platformDaily: 100 }, new Date());
      assert.deepEqual(decision, { granted: false, scope: "user" }, "usage from before the deploy still counts: no fresh allowance");
      const other = await reserveModelCall(instance.prisma as unknown as AiDb, mintPrincipal("admin", userB), { perUserDaily: 3, platformDaily: 100 }, new Date());
      assert.equal(other.granted, true);
    } finally {
      await instance.close();
    }
  });
});
