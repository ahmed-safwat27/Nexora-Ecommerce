import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";

import { DISABLED_CONFIG, isSurfaceEnabled, parseIntelligenceConfig } from "../lib/intelligence/config";
import { normalizeProviderError, ProviderError } from "../lib/intelligence/errors";
import { callProvider } from "../lib/intelligence/provider/call";
import { FakeProvider } from "../lib/intelligence/provider/fake";
import { createProvider } from "../lib/intelligence/provider";
import type { ModelProvider, ProviderRequest } from "../lib/intelligence/provider/types";
import { deriveTitle, sanitizeAssistantText, sanitizeUserText } from "../lib/intelligence/sanitize";
import { defineTool } from "../lib/intelligence/tools/define";
import { createToolRegistry } from "../lib/intelligence/tools/registry";
import { buildSystemPrompt } from "../lib/intelligence/prompts";
import { estimateCostMicros } from "../lib/intelligence/usage";

const REQUEST: ProviderRequest = { system: "s", messages: [{ role: "user", content: "hello" }], tools: [], model: "m", maxOutputTokens: 100 };

describe("intelligence configuration (feature flag and fail-closed rules)", () => {
  it("is disabled with an empty environment and needs no credential or setting", () => {
    const parsed = parseIntelligenceConfig({});
    assert.equal(parsed.ok, true);
    assert.equal(parsed.config.enabled, false);
    assert.equal(isSurfaceEnabled(parsed.config, "customer"), false);
    assert.equal(isSurfaceEnabled(parsed.config, "admin"), false);
  });

  it("ignores every other AI setting while the master switch is off, even malformed ones", () => {
    const parsed = parseIntelligenceConfig({ NEXORA_AI_ENABLED: "false", NEXORA_AI_PROVIDER: "garbage", NEXORA_AI_MAX_TOOL_ROUNDS: "-5" });
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.config, DISABLED_CONFIG);
  });

  it("fails closed on a malformed flag value (never 'enabled with defaults')", () => {
    const parsed = parseIntelligenceConfig({ NEXORA_AI_ENABLED: "yes" });
    assert.equal(parsed.ok, false);
    assert.equal(parsed.config.enabled, false);
  });

  it("requires a provider and a surface when enabled; no commercial provider id is accepted", () => {
    assert.equal(parseIntelligenceConfig({ NEXORA_AI_ENABLED: "true", NEXORA_AI_CUSTOMER_ENABLED: "true" }).ok, false);
    assert.equal(parseIntelligenceConfig({ NEXORA_AI_ENABLED: "true", NEXORA_AI_PROVIDER: "fake" }).ok, false);
    for (const vendor of ["openai", "anthropic", "gemini", "mistral"]) {
      const parsed = parseIntelligenceConfig({ NEXORA_AI_ENABLED: "true", NEXORA_AI_CUSTOMER_ENABLED: "true", NEXORA_AI_PROVIDER: vendor });
      assert.equal(parsed.ok, false, vendor);
      assert.equal(parsed.config.enabled, false);
    }
  });

  it("refuses the fake provider in production", () => {
    const base = { NEXORA_AI_ENABLED: "true", NEXORA_AI_CUSTOMER_ENABLED: "true", NEXORA_AI_PROVIDER: "fake" };
    assert.equal(parseIntelligenceConfig({ ...base, NODE_ENV: "development" }).ok, true);
    assert.equal(parseIntelligenceConfig({ ...base, NODE_ENV: "test" }).ok, true);
    const production = parseIntelligenceConfig({ ...base, NODE_ENV: "production" });
    assert.equal(production.ok, false);
    assert.equal(production.config.enabled, false);
  });

  it("enables only the surfaces whose own flag is on and applies bounded defaults", () => {
    const parsed = parseIntelligenceConfig({ NEXORA_AI_ENABLED: "true", NEXORA_AI_CUSTOMER_ENABLED: "true", NEXORA_AI_PROVIDER: "fake" });
    assert.equal(parsed.ok, true);
    const { config } = parsed;
    assert.equal(isSurfaceEnabled(config, "customer"), true);
    assert.equal(isSurfaceEnabled(config, "admin"), false);
    assert.equal(config.models.customer, "fake-model-1");
    assert.equal(config.retentionDays.customer, 30);
    assert.equal(config.providerTimeoutMs, 20_000);
  });

  it("rejects out-of-range numbers and half-specified pricing", () => {
    const base = { NEXORA_AI_ENABLED: "true", NEXORA_AI_ADMIN_ENABLED: "true", NEXORA_AI_PROVIDER: "fake" };
    assert.equal(parseIntelligenceConfig({ ...base, NEXORA_AI_PROVIDER_TIMEOUT_MS: "50" }).ok, false);
    assert.equal(parseIntelligenceConfig({ ...base, NEXORA_AI_RETENTION_DAYS_ADMIN: "9999" }).ok, false);
    assert.equal(parseIntelligenceConfig({ ...base, NEXORA_AI_PRICE_ADMIN_INPUT_MICROS_PER_MTOK: "100" }).ok, false);
    const priced = parseIntelligenceConfig({ ...base, NEXORA_AI_PRICE_ADMIN_INPUT_MICROS_PER_MTOK: "100", NEXORA_AI_PRICE_ADMIN_OUTPUT_MICROS_PER_MTOK: "300" });
    assert.equal(priced.ok, true);
    assert.deepEqual(priced.config.pricing.admin, { inputMicrosPerMTok: 100, outputMicrosPerMTok: 300 });
    assert.equal(priced.config.pricing.customer, null);
  });

  it("never echoes setting values in issues", () => {
    const parsed = parseIntelligenceConfig({ NEXORA_AI_ENABLED: "true", NEXORA_AI_ADMIN_ENABLED: "true", NEXORA_AI_PROVIDER: "fake", NEXORA_AI_MODEL_ADMIN: "bad model name!!SECRETVALUE" });
    assert.equal(parsed.ok, false);
    assert.ok(!JSON.stringify(parsed).includes("SECRETVALUE"));
  });
});

describe("provider error normalization", () => {
  it("maps statuses and network codes to closed codes with fixed messages", () => {
    assert.equal(normalizeProviderError({ status: 429 }).code, "rate_limited");
    assert.equal(normalizeProviderError({ status: 401 }).code, "auth");
    assert.equal(normalizeProviderError({ status: 503 }).code, "unavailable");
    assert.equal(normalizeProviderError({ status: 422 }).code, "invalid_request");
    assert.equal(normalizeProviderError({ status: 504 }).code, "timeout");
    assert.equal(normalizeProviderError({ name: "AbortError" }).code, "timeout");
    assert.equal(normalizeProviderError({ code: "ECONNRESET" }).code, "unavailable");
    assert.equal(normalizeProviderError("weird").code, "unknown");
  });

  it("discards the original message, which may hold request data or credentials", () => {
    const leaked = Object.assign(new Error("Authorization: Bearer sk-live-SECRET body={prompt}"), { status: 500 });
    const normalized = normalizeProviderError(leaked);
    assert.ok(!normalized.message.includes("SECRET"));
    assert.ok(!normalized.message.includes("prompt"));
    assert.equal(normalized.retryable, true);
  });
});

describe("callProvider: timeout, abort and response validation", () => {
  it("returns a validated response and a latency", async () => {
    const { response, latencyMs } = await callProvider(new FakeProvider(), REQUEST, { timeoutMs: 1000 });
    assert.match(response.text, /Fake assistant reply to: hello/);
    assert.ok(latencyMs >= 0);
  });

  it("times out an adapter that never answers and ignores the abort signal", async () => {
    const stuck: ModelProvider = { id: "stuck", capabilities: { toolCalling: true, streaming: false, structuredOutput: false }, generate: () => new Promise(() => undefined) };
    const started = Date.now();
    await assert.rejects(callProvider(stuck, REQUEST, { timeoutMs: 40 }), (error: unknown) => error instanceof ProviderError && error.code === "timeout");
    assert.ok(Date.now() - started < 1000);
  });

  it("aborts the signal when the deadline passes", async () => {
    let aborted = false;
    const provider: ModelProvider = {
      id: "p",
      capabilities: { toolCalling: true, streaming: false, structuredOutput: false },
      generate: (_request, { signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => { aborted = true; reject(new Error("x")); })),
    };
    await assert.rejects(callProvider(provider, REQUEST, { timeoutMs: 30 }));
    assert.equal(aborted, true);
  });

  it("normalizes thrown errors and rejects malformed responses as bad_response", async () => {
    const throwing: ModelProvider = { id: "t", capabilities: { toolCalling: true, streaming: false, structuredOutput: false }, generate: async () => { throw Object.assign(new Error("secret url https://x?key=abc"), { status: 429 }); } };
    await assert.rejects(callProvider(throwing, REQUEST, { timeoutMs: 500 }), (error: unknown) => error instanceof ProviderError && error.code === "rate_limited" && !error.message.includes("abc"));
    const malformed = { id: "m", capabilities: { toolCalling: true, streaming: false, structuredOutput: false }, generate: async () => ({ text: 5 }) } as unknown as ModelProvider;
    await assert.rejects(callProvider(malformed, REQUEST, { timeoutMs: 500 }), (error: unknown) => error instanceof ProviderError && error.code === "bad_response");
  });
});

describe("fake provider", () => {
  it("is deterministic and needs no credential", async () => {
    const a = await new FakeProvider().generate(REQUEST, { signal: new AbortController().signal });
    const b = await new FakeProvider().generate(REQUEST, { signal: new AbortController().signal });
    assert.deepEqual(a, b);
  });

  it("is the only provider the factory can build; 'none' throws", () => {
    assert.equal(createProvider({ provider: "fake" }).id, "fake");
    assert.throws(() => createProvider({ provider: "none" }));
  });
});

describe("sanitization", () => {
  it("strips HTML, scripts, markdown links/images and bidi overrides, and is idempotent", () => {
    const dirty = 'Hi <script>alert(1)</script><img src=x onerror=alert(1)> [click](javascript:alert(1)) ![p](https://evil/p.png) ok\u202E <b>bold</b><!-- c -->';
    const { text, changed } = sanitizeAssistantText(dirty);
    assert.equal(changed, true);
    for (const bad of ["<", ">", "script", "javascript", "evil", "\u202E", "onerror"]) assert.ok(!text.includes(bad), bad);
    assert.match(text, /click/);
    assert.equal(sanitizeAssistantText(text).text, text);
  });

  it("removes an unterminated script block", () => {
    assert.ok(!sanitizeAssistantText("a <script>steal()").text.includes("steal"));
  });

  it("keeps normal Arabic and English text, including RLM", () => {
    const text = "مرحبًا\u200F Nexora — الشحن 75 جنيهًا";
    assert.equal(sanitizeAssistantText(text).text, text);
    assert.equal(sanitizeAssistantText(text).changed, false);
  });

  it("truncates and strips control characters from user text", () => {
    assert.equal(sanitizeAssistantText("x".repeat(50), 10).text.length, 10);
    assert.equal(sanitizeUserText("a\u0000b\u202Ec\u001B"), "abc");
    assert.equal(deriveTitle("  hello   world  "), "hello world");
    assert.ok(deriveTitle("y".repeat(500)).length <= 60);
  });
});

describe("tool definition and registries", () => {
  const strict = z.strictObject({ q: z.string().max(20) });
  const make = (assistant: "customer" | "admin", name: string) =>
    defineTool({
      name,
      description: "d",
      assistant,
      inputSchema: strict,
      outputSchema: z.strictObject({ ok: z.boolean() }),
      dataClass: "PUBLIC",
      effect: "read",
      provenanceDefinition: "test",
      execute: async () => ({ ok: true }),
    });

  it("requires a strict object input schema", () => {
    assert.throws(() => defineTool({ name: "loose", description: "d", assistant: "customer", inputSchema: z.object({ q: z.string() }), outputSchema: z.object({}), dataClass: "PUBLIC", effect: "read", provenanceDefinition: "t", execute: async () => ({}) }), /strict/);
  });

  it("rejects bad names and non-read effects", () => {
    assert.throws(() => make("customer", "Bad Name"));
    assert.throws(() => defineTool({ name: "writer", description: "d", assistant: "admin", inputSchema: strict, outputSchema: z.object({}), dataClass: "INTERNAL", effect: "write" as unknown as "read", provenanceDefinition: "t", execute: async () => ({}) }), /read/);
  });

  it("validates input and reports field names only, never values", () => {
    const tool = make("customer", "echoTool");
    assert.deepEqual(tool.validateInput({ q: "ok" }), { ok: true, value: { q: "ok" } });
    const bad = tool.validateInput({ q: "z".repeat(99), userId: "SECRET-ID" });
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.ok(!JSON.stringify(bad.fields).includes("SECRET-ID"));
  });

  it("refuses to put a tool in the other assistant's registry and rejects duplicates", () => {
    assert.throws(() => createToolRegistry("customer", [make("admin", "adminOnlyTool")]), /cannot join/);
    assert.throws(() => createToolRegistry("admin", [make("admin", "dupTool"), make("admin", "dupTool")]), /Duplicate/);
  });

  it("resolves only its own tools and is immune to prototype keys", () => {
    const registry = createToolRegistry("customer", [make("customer", "ownTool")]);
    assert.ok(registry.get("ownTool"));
    for (const key of ["constructor", "__proto__", "toString", "adminOnlyTool"]) assert.equal(registry.get(key), undefined, key);
    assert.deepEqual(registry.descriptors().map((tool) => tool.name), ["ownTool"]);
  });
});

describe("prompts and cost", () => {
  it("builds the system prompt from closed inputs only", () => {
    const prompt = buildSystemPrompt("admin", "ar");
    assert.match(prompt, /untrusted/);
    assert.match(prompt, /Arabic/);
    assert.notEqual(buildSystemPrompt("customer", "en"), prompt);
  });

  it("estimates cost in micro-USD, null without pricing", () => {
    assert.equal(estimateCostMicros(null, { inputTokens: 100, outputTokens: 100 }), null);
    assert.equal(estimateCostMicros({ inputMicrosPerMTok: 1_000_000, outputMicrosPerMTok: 2_000_000 }, { inputTokens: 1000, outputTokens: 500 }), 2000);
  });
});
