import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { runChatTurn } from "../lib/intelligence/orchestrator";
import { AI_QUOTA_RETENTION_MS, AI_QUOTA_WINDOW_MS, reserveModelCall } from "../lib/intelligence/quota";
import { handleChatPost } from "../lib/intelligence/http";
import { FakeProvider } from "../lib/intelligence/provider/fake";
import { mintPrincipal } from "../lib/intelligence/types";
import type { AiDb } from "../lib/intelligence/usage";
import { USER_A, USER_B, enabledConfig, httpDeps } from "./helpers/intelligence";

type Call = string;
/** A recording stand-in for the transaction: lets the tests assert the exact order and arguments of the quota steps. */
function recordingDb(counts: { user: number; platform: number }, options: { failAt?: "lock" | "count" | "create" } = {}) {
  const log: Call[] = [];
  const whereLog: Array<Record<string, unknown>> = [];
  const tx = {
    $executeRaw: async () => { log.push("set_lock_timeout"); return 0; },
    $queryRaw: async () => { log.push("advisory_lock"); if (options.failAt === "lock") throw new Error("canceling statement due to lock timeout"); return [{ locked: "" }]; },
    aiQuotaReservation: {
      count: async ({ where }: { where: Record<string, unknown> }) => {
        if (options.failAt === "count") throw new Error("connection reset");
        whereLog.push(where);
        if ("userId" in where) { log.push("count_user"); return counts.user; }
        log.push("count_platform");
        return counts.platform;
      },
      create: async ({ data }: { data: { reservedAt: Date } }) => { if (options.failAt === "create") throw new Error("insert failed"); log.push("create"); whereLog.push(data); return { id: "res-1" }; },
    },
  };
  const db = { $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) } as unknown as AiDb;
  return { db, log, whereLog };
}

const NOW = new Date("2026-12-06T12:00:00.000Z");
const principal = mintPrincipal("customer", USER_A);
const limits = { perUserDaily: 5, platformDaily: 100 };

describe("reserveModelCall: the atomic reservation steps", () => {
  it("takes the lock BEFORE counting, counts user then platform, and inserts last", async () => {
    const { db, log } = recordingDb({ user: 0, platform: 0 });
    const decision = await reserveModelCall(db, principal, limits, NOW);
    assert.deepEqual(decision, { granted: true, reservationId: "res-1" });
    assert.deepEqual(log, ["set_lock_timeout", "advisory_lock", "count_user", "count_platform", "create"]);
  });

  it("counts the rolling 24-hour window ending now, per user AND per assistant, and stamps the row with the supplied clock", async () => {
    const { db, whereLog } = recordingDb({ user: 0, platform: 0 });
    await reserveModelCall(db, mintPrincipal("admin", USER_B), limits, NOW);
    const since = new Date(NOW.getTime() - AI_QUOTA_WINDOW_MS);
    assert.deepEqual(whereLog[0], { userId: USER_B, assistant: "ADMIN", reservedAt: { gte: since } });
    assert.deepEqual(whereLog[1], { reservedAt: { gte: since } });
    assert.deepEqual(whereLog[2], { assistant: "ADMIN", userId: USER_B, reservedAt: NOW });
    assert.equal(AI_QUOTA_WINDOW_MS, 24 * 60 * 60 * 1000);
  });

  it("grants at limit-1 and denies at the limit (user scope), without counting the platform or inserting", async () => {
    const granted = recordingDb({ user: 4, platform: 0 });
    assert.equal((await reserveModelCall(granted.db, principal, limits, NOW)).granted, true);
    const denied = recordingDb({ user: 5, platform: 0 });
    assert.deepEqual(await reserveModelCall(denied.db, principal, limits, NOW), { granted: false, scope: "user" });
    assert.deepEqual(denied.log, ["set_lock_timeout", "advisory_lock", "count_user"]);
  });

  it("denies at the platform ceiling (platform scope) without inserting", async () => {
    const granted = recordingDb({ user: 0, platform: 99 });
    assert.equal((await reserveModelCall(granted.db, principal, limits, NOW)).granted, true);
    const denied = recordingDb({ user: 0, platform: 100 });
    assert.deepEqual(await reserveModelCall(denied.db, principal, limits, NOW), { granted: false, scope: "platform" });
    assert.ok(!denied.log.includes("create"));
  });

  it("rejects (never grants) when any step fails, so the caller can fail closed", async () => {
    for (const failAt of ["lock", "count", "create"] as const) {
      const { db } = recordingDb({ user: 0, platform: 0 }, { failAt });
      await assert.rejects(reserveModelCall(db, principal, limits, NOW), Error, failAt);
    }
  });

  it("keeps reservation rows twice as long as the window it enforces", () => {
    assert.equal(AI_QUOTA_RETENTION_MS, 2 * AI_QUOTA_WINDOW_MS);
  });
});

/** A database that fails the test if anything other than the reservation transaction is used. */
function reservationOnlyDb(behaviour: "deny_user" | "deny_platform" | "throw") {
  const touched: string[] = [];
  const tx = {
    $executeRaw: async () => 0,
    $queryRaw: async () => [],
    aiQuotaReservation: {
      count: async ({ where }: { where: Record<string, unknown> }) => ("userId" in where ? (behaviour === "deny_user" ? 99999 : 0) : 99999),
      create: async () => { touched.push("create"); return { id: "x" }; },
    },
  };
  const db = new Proxy({}, {
    get(_t, property) {
      if (property === "$transaction") return async (fn: (t: typeof tx) => Promise<unknown>) => { if (behaviour === "throw") throw new Error("connection refused: password=hunter2"); return fn(tx); };
      touched.push(String(property));
      throw new Error(`unexpected database use: ${String(property)}`);
    },
  }) as unknown as AiDb;
  return { db, touched };
}

describe("orchestrator: quota decisions happen before the provider and reveal nothing", () => {
  const input = { message: "hi", locale: "en" as const };

  it("a denied reservation returns quota_exceeded and the provider is never called (either scope)", async () => {
    for (const behaviour of ["deny_user", "deny_platform"] as const) {
      const { db, touched } = reservationOnlyDb(behaviour);
      let providerCalls = 0;
      const provider = new FakeProvider({ script: async () => { providerCalls += 1; throw new Error("must not be called"); } });
      const result = await runChatTurn({ ...httpDeps({ db, provider }), db }, principalFor(`quota-deny-${behaviour}`), input);
      assert.deepEqual(result, { ok: false, code: "quota_exceeded" });
      assert.equal(providerCalls, 0);
      assert.deepEqual(touched, [], "no usage row, no conversation, no reservation insert");
    }
  });

  it("a failed reservation fails CLOSED (quota_unavailable), never calls the provider, and leaks no error text", async () => {
    const { db, touched } = reservationOnlyDb("throw");
    let providerCalls = 0;
    const provider = new FakeProvider({ script: async () => { providerCalls += 1; throw new Error("must not be called"); } });
    const logged: string[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => { logged.push(JSON.stringify(args)); };
    try {
      const result = await runChatTurn({ ...httpDeps({ db, provider }), db }, principalFor("quota-throw"), input);
      assert.deepEqual(result, { ok: false, code: "quota_unavailable" });
    } finally {
      console.error = original;
    }
    assert.equal(providerCalls, 0);
    assert.deepEqual(touched, []);
    assert.ok(!logged.join("").includes("hunter2"), "the raw error (which may contain secrets) is not logged");
  });

  it("HTTP: quota_exceeded is 429 with only the code; a failed reservation is a generic 503; neither mentions quota internals", async () => {
    const post = (db: AiDb, user: string) =>
      handleChatPost(httpDeps({ db, session: user, roleMap: { [user]: "USER" } }), "customer", new Request("https://shop.example/c", { method: "POST", headers: { "content-type": "application/json", origin: "https://shop.example" }, body: JSON.stringify({ message: "hi" }) }));

    const denied = await post(reservationOnlyDb("deny_platform").db, "55555555-5555-4555-8555-555555555551");
    assert.equal(denied.status, 429);
    assert.deepEqual(await denied.json(), { error: { code: "quota_exceeded" } });

    const original = console.error;
    console.error = () => undefined;
    let unavailable: Response;
    try {
      unavailable = await post(reservationOnlyDb("throw").db, "55555555-5555-4555-8555-555555555552");
    } finally {
      console.error = original;
    }
    assert.equal(unavailable.status, 503);
    const body = JSON.stringify(await unavailable.json());
    assert.equal(body, JSON.stringify({ error: { code: "provider_unavailable" } }));
    for (const word of ["quota", "ledger", "reserv", "lock", "limit", "platform", "scope"]) assert.ok(!body.toLowerCase().includes(word), word);
    assert.ok(!(denied.headers.get("retry-after")), "no Retry-After hint is invented for a daily limit");
  });

  it("the configuration still maps to the same limits (per assistant per user, and platform-wide)", () => {
    const config = enabledConfig({ NEXORA_AI_DAILY_CALLS_CUSTOMER: "7", NEXORA_AI_DAILY_CALLS_ADMIN: "9", NEXORA_AI_GLOBAL_DAILY_CALL_CEILING: "11" });
    assert.deepEqual([config.dailyCallQuota.customer, config.dailyCallQuota.admin, config.globalDailyCallCeiling], [7, 9, 11]);
  });
});

function principalFor(label: string) {
  // deterministic valid uuid per label
  const hex = Buffer.from(label).toString("hex").padEnd(32, "0").slice(0, 32);
  return mintPrincipal("customer", `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`);
}
