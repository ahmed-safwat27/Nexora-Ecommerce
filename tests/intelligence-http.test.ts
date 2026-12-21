import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  handleChatPost,
  handleDeleteConversation,
  handleGetConversation,
  handleListConversations,
  isSameOriginRequest,
} from "../lib/intelligence/http";
import { parseIntelligenceConfig } from "../lib/intelligence/config";
import { ADMIN_1, USER_A, enabledConfig, httpDeps, untouchableDb } from "./helpers/intelligence";

const URL_BASE = "https://shop.example";
const CONV = "44444444-4444-4444-8444-444444444444";

function post(body: unknown, headers: Record<string, string> = {}, raw?: string) {
  const text = raw ?? JSON.stringify(body);
  return new Request(`${URL_BASE}/api/ai/customer/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: URL_BASE, "sec-fetch-site": "same-origin", ...headers },
    body: text,
  });
}
const get = (path: string) => new Request(`${URL_BASE}${path}`, { headers: { "sec-fetch-site": "same-origin" } });
const status = async (response: Response) => ({ status: response.status, body: await response.json() as { error?: { code: string } } });

describe("HTTP boundary: feature flag off (the default)", () => {
  const disabled = parseIntelligenceConfig({});

  it("returns 404 for every endpoint and touches no session, role lookup, provider or database", async () => {
    const { db, touched } = untouchableDb();
    const calls = { session: 0, provider: 0, roleLookups: 0 };
    const deps = httpDeps({ db, config: disabled.config, calls });
    for (const assistant of ["customer", "admin"]) {
      const responses = [
        await handleChatPost(deps, assistant, post({ message: "hi" })),
        await handleListConversations(deps, assistant, get(`/api/ai/${assistant}/conversations`)),
        await handleGetConversation(deps, assistant, CONV, get(`/api/ai/${assistant}/conversations/${CONV}`)),
        await handleDeleteConversation(deps, assistant, CONV, new Request(`${URL_BASE}/x`, { method: "DELETE" })),
      ];
      for (const response of responses) assert.equal(response.status, 404);
    }
    assert.deepEqual(calls, { session: 0, provider: 0, roleLookups: 0 });
    assert.equal(touched(), 0);
  });

  it("per-assistant flags: an assistant whose own flag is off is a 404 even when the other is on", async () => {
    const { db } = untouchableDb();
    const customerOnly = parseIntelligenceConfig({ NEXORA_AI_ENABLED: "true", NEXORA_AI_CUSTOMER_ENABLED: "true", NEXORA_AI_PROVIDER: "fake", NODE_ENV: "test" }).config;
    const deps = httpDeps({ db, config: customerOnly, session: ADMIN_1 });
    const response = await handleChatPost(deps, "admin", post({ message: "hi" }));
    assert.equal(response.status, 404);
  });

  it("unknown assistant names are 404 whatever the configuration", async () => {
    const { db } = untouchableDb();
    for (const name of ["root", "CUSTOMER", "customer ", "__proto__", "constructor", ""]) {
      assert.equal((await handleChatPost(httpDeps({ db }), name, post({ message: "hi" }))).status, 404, name);
    }
  });
});

describe("HTTP boundary: identity comes from the server only", () => {
  it("returns 401 without a session and never reaches the database or the provider", async () => {
    const { db, touched } = untouchableDb();
    const calls = { session: 0, provider: 0, roleLookups: 0 };
    const response = await handleChatPost(httpDeps({ db, session: null, calls }), "customer", post({ message: "hi" }));
    assert.equal(response.status, 401);
    assert.equal(calls.provider, 0);
    assert.equal(touched(), 0);
  });

  it("returns 403 for an ordinary user on the admin assistant, before any data access", async () => {
    const { db, touched } = untouchableDb();
    const calls = { session: 0, provider: 0, roleLookups: 0 };
    const response = await handleChatPost(httpDeps({ db, session: USER_A, calls }), "admin", new Request(`${URL_BASE}/api/ai/admin/chat`, { method: "POST", headers: { "content-type": "application/json", origin: URL_BASE }, body: JSON.stringify({ message: "hi" }) }));
    assert.deepEqual(await status(response), { status: 403, body: { error: { code: "forbidden" } } });
    assert.equal(calls.provider, 0);
    assert.equal(touched(), 0);
  });

  it("rejects client-supplied role / identity / assistant / permission fields with 400 and does nothing", async () => {
    const attacks = [
      { message: "hi", role: "ADMIN" },
      { message: "hi", userId: ADMIN_1 },
      { message: "hi", assistant: "admin" },
      { message: "hi", permissions: ["*"] },
      { message: "hi", principal: { assistant: "admin", userId: ADMIN_1 } },
      { message: "hi", isAdmin: true },
      { message: "hi", conversationId: CONV, role: "ADMIN" },
    ];
    for (const body of attacks) {
      const { db, touched } = untouchableDb();
      const calls = { session: 0, provider: 0, roleLookups: 0 };
      const response = await handleChatPost(httpDeps({ db, calls }), "customer", post(body));
      assert.deepEqual(await status(response), { status: 400, body: { error: { code: "invalid_request" } } }, JSON.stringify(body));
      assert.equal(calls.provider, 0);
      assert.equal(touched(), 0);
    }
  });

  it("ignores identity and role headers entirely", async () => {
    const { db } = untouchableDb();
    const response = await handleChatPost(
      httpDeps({ db, session: USER_A }),
      "admin",
      post({ message: "hi" }, { "x-user-id": ADMIN_1, "x-role": "ADMIN", authorization: "Bearer ADMIN", cookie: "role=ADMIN" }),
    );
    assert.equal(response.status, 403);
  });
});

describe("HTTP boundary: request hygiene", () => {
  const cases: Array<[string, Request, number, string]> = [
    ["not JSON", post(null, {}, "{oops"), 400, "invalid_request"],
    ["empty message", post({ message: "" }), 400, "invalid_request"],
    ["message too long", post({ message: "a".repeat(5000) }), 400, "invalid_request"],
    ["whitespace only message", post({ message: "  \n\t " }), 400, "invalid_request"],
    ["bad conversation id", post({ message: "hi", conversationId: "1 OR 1=1" }), 400, "invalid_request"],
    ["wrong content type", post({ message: "hi" }, { "content-type": "text/plain" }), 415, "unsupported_media_type"],
    ["oversize body", post(null, {}, JSON.stringify({ message: "a".repeat(20_000) })), 413, "payload_too_large"],
    ["array body", post(null, {}, "[]"), 400, "invalid_request"],
  ];
  for (const [name, request, expectedStatus, code] of cases) {
    it(`rejects ${name} before any data access`, async () => {
      const { db, touched } = untouchableDb();
      const calls = { session: 0, provider: 0, roleLookups: 0 };
      const result = await status(await handleChatPost(httpDeps({ db, calls }), "customer", request));
      assert.deepEqual(result, { status: expectedStatus, body: { error: { code } } });
      assert.equal(calls.provider, 0);
      assert.equal(touched(), 0);
    });
  }

  it("blocks cross-origin state-changing requests before reading the session", async () => {
    const { db } = untouchableDb();
    const calls = { session: 0, provider: 0, roleLookups: 0 };
    for (const headers of [{ origin: "https://evil.example" } as Record<string, string>, { "sec-fetch-site": "cross-site" } as Record<string, string>, { origin: "null" } as Record<string, string>]) {
      const response = await handleChatPost(httpDeps({ db, calls }), "customer", post({ message: "hi" }, headers));
      assert.equal(response.status, 403);
    }
    assert.equal(calls.session, 0);
    const del = await handleDeleteConversation(httpDeps({ db, calls }), "customer", CONV, new Request(`${URL_BASE}/x`, { method: "DELETE", headers: { origin: "https://evil.example" } }));
    assert.equal(del.status, 403);
  });

  it("isSameOriginRequest accepts same-origin, none and missing headers", () => {
    assert.equal(isSameOriginRequest(new Request(URL_BASE, { headers: { origin: URL_BASE } })), true);
    assert.equal(isSameOriginRequest(new Request(URL_BASE, { headers: { "sec-fetch-site": "none" } })), true);
    assert.equal(isSameOriginRequest(new Request(URL_BASE)), true);
    assert.equal(isSameOriginRequest(new Request(URL_BASE, { headers: { origin: "http://shop.example" } })), false);
  });

  it("returns 404 for malformed conversation ids on read and delete", async () => {
    const { db, touched } = untouchableDb();
    const deps = httpDeps({ db });
    assert.equal((await handleGetConversation(deps, "customer", "../../etc/passwd", get("/x"))).status, 404);
    assert.equal((await handleDeleteConversation(deps, "customer", "1;DROP", new Request(`${URL_BASE}/x`, { method: "DELETE" }))).status, 404);
    assert.equal(touched(), 0);
  });

  it("sets Cache-Control: no-store on error responses", async () => {
    const { db } = untouchableDb();
    const response = await handleChatPost(httpDeps({ db, session: null }), "customer", post({ message: "hi" }));
    assert.equal(response.headers.get("cache-control"), "no-store");
  });

  it("enabledConfig helper is itself valid", () => {
    assert.equal(enabledConfig().enabled, true);
  });
});
