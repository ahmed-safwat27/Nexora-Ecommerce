import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";

import { executeToolCall } from "../lib/intelligence/tools/pipeline";
import { defineTool } from "../lib/intelligence/tools/define";
import { createToolRegistry } from "../lib/intelligence/tools/registry";
import { createAdminToolRegistry, getAssistantStatusTool } from "../lib/intelligence/admin/tools";
import { createCustomerToolRegistry } from "../lib/intelligence/customer/tools";
import { mintPrincipal } from "../lib/intelligence/types";
import { resolvePrincipal, verifyPrincipal } from "../lib/intelligence/principal";
import { ADMIN_1, USER_A, USER_B, pipelineDeps, roles, spyTool, type DataSpy } from "./helpers/intelligence";

const call = (name: string, args: unknown, id = "c1") => ({ id, name, arguments: typeof args === "string" ? args : JSON.stringify(args) });

describe("tool pipeline: authorization and validation happen before any data access", () => {
  it("executes a valid call, validates output, adds provenance and records usage", async () => {
    const spy: DataSpy = { reads: 0, lastInput: null };
    const registry = createToolRegistry("customer", [spyTool("customer", spy)]);
    const usage: Array<{ toolName: string; outcome: string; errorCode?: string }> = [];
    const envelope = await executeToolCall(registry, mintPrincipal("customer", USER_A), call("spyTool", { query: "shoes" }), pipelineDeps({ usage }));
    assert.equal(envelope.ok, true);
    if (envelope.ok) {
      assert.deepEqual(envelope.data, { value: "result-for-shoes" });
      assert.equal(envelope.provenance[0].source, "internal");
      assert.equal(envelope.provenance[0].retrievedAt, "2026-12-05T10:00:00.000Z");
    }
    assert.equal(spy.reads, 1);
    assert.equal(usage.length, 1);
    assert.equal(usage[0].toolName, "spyTool");
    assert.equal(usage[0].outcome, "SUCCESS");
  });

  it("rejects a principal of the other assistant before the tool is even resolved", async () => {
    const spy: DataSpy = { reads: 0, lastInput: null };
    const registry = createToolRegistry("admin", [spyTool("admin", spy)]);
    const envelope = await executeToolCall(registry, mintPrincipal("customer", USER_A), call("spyTool", { query: "x" }), pipelineDeps());
    assert.deepEqual(envelope.ok === false && envelope.error.code, "unauthorized");
    assert.equal(spy.reads, 0);
  });

  it("does not resolve another assistant's tool name (unknown_tool) and reads nothing", async () => {
    const customer = createCustomerToolRegistry();
    const admin = createAdminToolRegistry();
    assert.ok(admin.get(getAssistantStatusTool.name));
    const envelope = await executeToolCall(customer, mintPrincipal("customer", USER_A), call(getAssistantStatusTool.name, {}), pipelineDeps());
    assert.equal(envelope.ok === false && envelope.error.code, "unknown_tool");
    const reverse = await executeToolCall(admin, mintPrincipal("admin", ADMIN_1), call("getShippingPolicy", {}), pipelineDeps());
    assert.equal(reverse.ok === false && reverse.error.code, "unknown_tool");
  });

  it("re-verifies the principal on every call: a revoked admin is unauthorized with zero reads", async () => {
    const spy: DataSpy = { reads: 0, lastInput: null };
    const registry = createToolRegistry("admin", [spyTool("admin", spy)]);
    const principal = mintPrincipal("admin", ADMIN_1);
    let role = "ADMIN";
    const verify = (p: typeof principal) => verifyPrincipal(p, async () => role);
    const deps = pipelineDeps({ verifyPrincipal: verify });
    assert.equal((await executeToolCall(registry, principal, call("spyTool", { query: "a" }), deps)).ok, true);
    role = "USER"; // demoted mid-conversation
    const envelope = await executeToolCall(registry, principal, call("spyTool", { query: "b" }), deps);
    assert.equal(envelope.ok === false && envelope.error.code, "unauthorized");
    assert.equal(spy.reads, 1);
  });

  it("fails closed when verification itself throws", async () => {
    const spy: DataSpy = { reads: 0, lastInput: null };
    const registry = createToolRegistry("customer", [spyTool("customer", spy)]);
    const deps = pipelineDeps({ verifyPrincipal: async () => { throw new Error("db down: password=hunter2"); } });
    const envelope = await executeToolCall(registry, mintPrincipal("customer", USER_A), call("spyTool", { query: "a" }), deps);
    assert.equal(envelope.ok, false);
    assert.ok(!JSON.stringify(envelope).includes("hunter2"));
    assert.equal(spy.reads, 0);
  });

  it("rejects invalid input of every shape with zero reads and without echoing values", async () => {
    const spy: DataSpy = { reads: 0, lastInput: null };
    const registry = createToolRegistry("customer", [spyTool("customer", spy)]);
    const principal = mintPrincipal("customer", USER_A);
    const cases: unknown[] = [
      "not json",
      "[]",
      "42",
      "null",
      { query: 123 },
      { query: "x".repeat(41) },
      {},
      { query: "ok", extra: "SMUGGLED" },
      { query: "ok", userId: USER_B },
      { query: "ok", role: "ADMIN" },
      { query: "ok", permissions: ["*"] },
      { query: "'; DROP TABLE \"User\"; --", extra: 1 },
      JSON.stringify({ query: "y".repeat(5000) }),
    ];
    for (const args of cases) {
      const envelope = await executeToolCall(registry, principal, call("spyTool", args), pipelineDeps());
      assert.equal(envelope.ok, false, JSON.stringify(args));
      assert.equal(envelope.ok === false && envelope.error.code, "invalid_input");
      assert.ok(!JSON.stringify(envelope).includes("SMUGGLED"));
      assert.ok(!JSON.stringify(envelope).includes(USER_B));
    }
    assert.equal(spy.reads, 0);
  });

  it("honors a tool-level authorize denial before execute", async () => {
    let reads = 0;
    const tool = defineTool({
      name: "gatedTool",
      description: "d",
      assistant: "admin",
      inputSchema: z.strictObject({}),
      outputSchema: z.strictObject({ n: z.number() }),
      dataClass: "RESTRICTED_FINANCIAL",
      effect: "read",
      provenanceDefinition: "t",
      authorize: () => ({ allowed: false }),
      execute: async () => { reads += 1; return { n: 1 }; },
    });
    const envelope = await executeToolCall(createToolRegistry("admin", [tool]), mintPrincipal("admin", ADMIN_1), call("gatedTool", {}), pipelineDeps());
    assert.equal(envelope.ok === false && envelope.error.code, "unauthorized");
    assert.equal(reads, 0);
  });

  it("hides execution errors behind a fixed message and logs only the class", async () => {
    const tool = defineTool({
      name: "boomTool", description: "d", assistant: "customer", inputSchema: z.strictObject({}), outputSchema: z.strictObject({}), dataClass: "PUBLIC", effect: "read", provenanceDefinition: "t",
      execute: async () => { throw new Error('select * from "User" where password = $1'); },
    });
    const logged: unknown[][] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => { logged.push(args); };
    try {
      const envelope = await executeToolCall(createToolRegistry("customer", [tool]), mintPrincipal("customer", USER_A), call("boomTool", {}), pipelineDeps());
      assert.equal(envelope.ok === false && envelope.error.code, "execution_failed");
      assert.ok(!JSON.stringify(envelope).includes("select"));
      assert.ok(!JSON.stringify(logged).includes("password"));
    } finally {
      console.error = original;
    }
  });

  it("times out a slow tool", async () => {
    const tool = defineTool({
      name: "slowTool", description: "d", assistant: "customer", inputSchema: z.strictObject({}), outputSchema: z.strictObject({}), dataClass: "PUBLIC", effect: "read", provenanceDefinition: "t", timeoutMs: 30,
      execute: () => new Promise(() => undefined),
    });
    const envelope = await executeToolCall(createToolRegistry("customer", [tool]), mintPrincipal("customer", USER_A), call("slowTool", {}), pipelineDeps());
    assert.equal(envelope.ok === false && envelope.error.code, "timeout");
  });

  it("never lets fields outside the output schema reach the model (no leakage)", async () => {
    const tool = defineTool({
      name: "leakyTool", description: "d", assistant: "customer", inputSchema: z.strictObject({}), outputSchema: z.strictObject({ name: z.string() }), dataClass: "PUBLIC", effect: "read", provenanceDefinition: "t",
      execute: async () => ({ name: "ok", supplierCost: 12.5 }) as unknown as { name: string },
    });
    const envelope = await executeToolCall(createToolRegistry("customer", [tool]), mintPrincipal("customer", USER_A), call("leakyTool", {}), pipelineDeps());
    assert.equal(envelope.ok === false && envelope.error.code, "output_invalid");
    assert.ok(!JSON.stringify(envelope).includes("supplierCost"));
  });

  it("rejects oversized results", async () => {
    const tool = defineTool({
      name: "bigTool", description: "d", assistant: "customer", inputSchema: z.strictObject({}), outputSchema: z.strictObject({ text: z.string() }), dataClass: "PUBLIC", effect: "read", provenanceDefinition: "t", maxResultChars: 100,
      execute: async () => ({ text: "x".repeat(500) }),
    });
    const envelope = await executeToolCall(createToolRegistry("customer", [tool]), mintPrincipal("customer", USER_A), call("bigTool", {}), pipelineDeps());
    assert.equal(envelope.ok === false && envelope.error.code, "result_too_large");
  });
});

describe("principal resolution is server-derived", () => {
  const lookup = roles({ [USER_A]: "USER", [ADMIN_1]: "ADMIN" });

  it("requires a session user id that exists", async () => {
    for (const id of [null, undefined, "", "not-a-uuid", USER_B]) {
      const result = await resolvePrincipal("customer", id as string | null, lookup);
      assert.equal(result.ok, false, String(id));
      assert.equal(!result.ok && result.status, 401);
    }
  });

  it("gives an ordinary user a customer principal and refuses the admin assistant (403)", async () => {
    const customer = await resolvePrincipal("customer", USER_A, lookup);
    assert.equal(customer.ok, true);
    const admin = await resolvePrincipal("admin", USER_A, lookup);
    assert.equal(!admin.ok && admin.status, 403);
  });

  it("gives an administrator the admin principal only from the database role", async () => {
    const result = await resolvePrincipal("admin", ADMIN_1, lookup);
    assert.equal(result.ok && result.principal.assistant, "admin");
  });

  it("uses a fresh database role, never a stale claim: demotion takes effect", async () => {
    let role = "ADMIN";
    const live = async () => role;
    assert.equal((await resolvePrincipal("admin", ADMIN_1, live)).ok, true);
    role = "USER";
    assert.equal((await resolvePrincipal("admin", ADMIN_1, live)).ok, false);
  });
});
