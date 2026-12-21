import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseIntelligenceConfig } from "../lib/intelligence/config";
import { handleChatPost, isSameOriginRequest } from "../lib/intelligence/http";
import { handleAnonymousChatPost, handleAnonymousSessionDelete, handleAnonymousSessionGet } from "../lib/intelligence/http-anonymous";
import { FakeProvider } from "../lib/intelligence/provider/fake";
import { httpDeps, untouchableDb, USER_A } from "./helpers/intelligence";

/** Track B / AI-2.1: same-origin check behind a proxy, and the feature-flag matrix (no database). */
describe("AI-2.1: same-origin check behind a reverse proxy", () => {
  const request = (headers: Record<string, string>) => new Request("https://localhost:3000/api/ai/customer/chat", { method: "POST", headers });
  const app = "https://shop.example/";

  it("accepts the configured canonical origin even though request.url is the listen address", () => {
    assert.equal(isSameOriginRequest(request({ origin: "https://shop.example", "sec-fetch-site": "same-origin" }), app), true);
  });

  it("still refuses every other origin, and never trusts Host or X-Forwarded-Host", () => {
    for (const origin of ["https://evil.example", "http://shop.example", "https://shop.example.evil.example", "null"]) {
      assert.equal(isSameOriginRequest(request({ origin, host: "evil.example", "x-forwarded-host": "evil.example" }), app), false, origin);
    }
    assert.equal(isSameOriginRequest(request({ origin: "https://shop.example", host: "shop.example" }), ""), false);
    assert.equal(isSameOriginRequest(request({ origin: "https://shop.example", "sec-fetch-site": "cross-site" }), app), false);
    assert.equal(isSameOriginRequest(request({ origin: "https://shop.example" }), "not a url"), false);
  });
});

describe("AI-2.1: the HTTP boundary uses the configured canonical URL", () => {
  it("a proxied request is accepted only when the deployment's URL is supplied", async () => {
    const provider = new FakeProvider({});
    const run = async (appUrl?: string) => {
      const untouched = untouchableDb();
      const config = parseIntelligenceConfig({ NEXORA_AI_ENABLED: "true", NEXORA_AI_CUSTOMER_ENABLED: "true", NEXORA_AI_PROVIDER: "fake", NODE_ENV: "test" });
      assert.ok(config.ok);
      const deps = { ...httpDeps({ db: untouched.db, provider, session: USER_A, config: config.config }), appUrl };
      const request = new Request("https://localhost:3000/api/ai/customer/chat", { method: "POST", headers: { "content-type": "application/json", origin: "https://shop.example" }, body: "{" });
      return (await handleChatPost(deps, "customer", request)).status;
    };
    assert.equal(await run(undefined), 403);
    assert.equal(await run("https://shop.example"), 400, "passes the origin check and reaches body validation");
  });
});

describe("AI-2.1: feature flags", () => {
  const BASE = "https://shop.example";
  const on = { NEXORA_AI_ENABLED: "true", NEXORA_AI_PROVIDER: "fake", NODE_ENV: "test" };

  async function statuses(env: Record<string, string>) {
    const parsed = parseIntelligenceConfig(env);
    assert.ok(parsed.ok);
    const untouched = untouchableDb();
    let providerCalls = 0;
    const provider = new FakeProvider({ script: () => { providerCalls += 1; throw new Error("must not be called"); } });
    const deps = (session: string | null) => httpDeps({ db: untouched.db, provider, session, config: parsed.config });
    const post = (path: string) => new Request(`${BASE}${path}`, { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ message: "hi" }) });
    const anonymous = [
      await handleAnonymousChatPost(deps(null), post("/api/ai/public/chat")),
      await handleAnonymousSessionGet(deps(null), new Request(`${BASE}/api/ai/public/session`)),
      await handleAnonymousSessionDelete(deps(null), new Request(`${BASE}/api/ai/public/session`, { method: "DELETE", headers: { origin: BASE } })),
    ];
    const signedIn = await handleChatPost(deps(USER_A), "customer", post("/api/ai/customer/chat"));
    assert.equal(untouched.touched(), 0, "no session, usage or quota access");
    assert.equal(providerCalls, 0);
    assert.ok(anonymous.every((r) => r.headers.get("set-cookie") === null));
    return { anonymous: anonymous.map((r) => r.status), signedIn: signedIn.status };
  }

  for (const [name, env] of [["all flags off", {}], ["master on, admin on, customer off", { ...on, NEXORA_AI_ADMIN_ENABLED: "true" }]] as Array<[string, Record<string, string>]>) {
    it(`${name}: every customer route is a 404 with no database or provider use`, async () => {
      assert.deepEqual(await statuses(env), { anonymous: [404, 404, 404], signedIn: 404 });
    });
  }

  it("master on with no surface enabled is an invalid configuration (fails closed)", () => {
    assert.equal(parseIntelligenceConfig(on).ok, false);
  });

  it("customer on, anonymous off: anonymous stays off (signed-in serving is covered by the integration tests)", () => {
    const parsed = parseIntelligenceConfig({ ...on, NEXORA_AI_CUSTOMER_ENABLED: "true" });
    assert.ok(parsed.ok && parsed.config.surfaces.customer && !parsed.config.anonymous.enabled);
  });

  it("an unknown provider, and the fake provider in production, are refused", () => {
    const customer = { ...on, NEXORA_AI_CUSTOMER_ENABLED: "true" };
    assert.equal(parseIntelligenceConfig({ ...customer, NEXORA_AI_PROVIDER: "nope" }).ok, false);
    assert.equal(parseIntelligenceConfig({ ...customer, NODE_ENV: "production" }).ok, false);
    assert.equal(parseIntelligenceConfig(customer).ok, true);
  });
});
