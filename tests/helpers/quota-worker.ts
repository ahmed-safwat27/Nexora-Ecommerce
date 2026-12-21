/**
 * Child-process worker for tests/integration/intelligence-quota-db.test.ts: a REAL separate Node process, with its own module
 * state (so its own in-memory per-minute limiter), its own connection pool and its own provider counter. It fires N concurrent
 * chat requests as one user and prints the outcome as JSON on the last line of stdout.
 */
import { createInMemoryRateLimiter } from "../../lib/intelligence/rate-limiter";
import { FakeProvider } from "../../lib/intelligence/provider/fake";
import { enabledConfig } from "./intelligence";
import { CallCounter, createInstance, depsFor, sendChat, slowScript } from "./quota-harness";

async function main() {
  const { QUOTA_DB_URL, QUOTA_SCHEMA, QUOTA_USER_ID, QUOTA_REQUESTS, QUOTA_DAILY } = process.env;
  if (!QUOTA_DB_URL || !QUOTA_SCHEMA || !QUOTA_USER_ID) throw new Error("missing worker environment");
  const instance = await createInstance(QUOTA_DB_URL, QUOTA_SCHEMA, createInMemoryRateLimiter());
  const counter = new CallCounter();
  const make = depsFor(instance, new FakeProvider({ script: slowScript(counter, 150) }), enabledConfig({ NEXORA_AI_DAILY_CALLS_CUSTOMER: QUOTA_DAILY ?? "5" }));
  const responses = await Promise.all(Array.from({ length: Number(QUOTA_REQUESTS ?? "8") }, () => sendChat(make(QUOTA_USER_ID))));
  const statuses = responses.map((response) => response.status);
  await instance.close();
  console.log(JSON.stringify({ providerCalls: counter.total, statuses }));
}

main().catch((error) => {
  console.error("worker failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
