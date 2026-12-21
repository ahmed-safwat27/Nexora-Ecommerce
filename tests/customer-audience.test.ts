import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";

import { defineTool } from "../lib/intelligence/tools/define";
import { createToolRegistry } from "../lib/intelligence/tools/registry";
import { executeToolCall } from "../lib/intelligence/tools/pipeline";
import { createCustomerToolRegistry } from "../lib/intelligence/customer/tools";
import { mintAnonymousPrincipal, mintPrincipal } from "../lib/intelligence/types";
import { pipelineDeps } from "./helpers/intelligence";

const base = { description: "d", assistant: "customer" as const, inputSchema: z.strictObject({}), outputSchema: z.strictObject({ v: z.string() }), effect: "read" as const, provenanceDefinition: "t" };
const calls = (reads: { n: number }) => ({ async execute() { reads.n += 1; return { v: "x" }; } });
const anon = () => mintAnonymousPrincipal("99999999-9999-4999-8999-999999999999");
const run = (registry: ReturnType<typeof createToolRegistry>, name: string, actor = anon()) => executeToolCall(registry, actor, { id: "1", name, arguments: "{}" }, pipelineDeps({ verifyAnonymous: async () => true }));

describe("AI-2 tool audience (anonymous access)", () => {
  it("a tool that does not declare an audience is NOT available to anonymous visitors (fail-safe default)", async () => {
    const reads = { n: 0 };
    const tool = defineTool({ ...base, name: "forgetful", dataClass: "PUBLIC", ...calls(reads) });
    assert.equal(tool.audience, "signedIn");
    const result = await run(createToolRegistry("customer", [tool]), "forgetful");
    assert.equal(result.ok, false);
    assert.equal(reads.n, 0, "no execution, no data access");
    const signedIn = await executeToolCall(createToolRegistry("customer", [tool]), mintPrincipal("customer", "11111111-1111-4111-8111-111111111111"), { id: "1", name: "forgetful", arguments: "{}" }, pipelineDeps());
    assert.equal(signedIn.ok, true, "signed-in customers still can use it");
  });

  it("an explicitly public tool is available to anonymous visitors", async () => {
    const reads = { n: 0 };
    const tool = defineTool({ ...base, name: "open", dataClass: "PUBLIC", audience: "anyone", ...calls(reads) });
    assert.equal((await run(createToolRegistry("customer", [tool]), "open")).ok, true);
    assert.equal(reads.n, 1);
  });

  it("only PUBLIC data may be offered to anonymous visitors, and an anonymous-capable tool cannot carry a custom authorize rule", () => {
    for (const dataClass of ["CUSTOMER_OWNED", "INTERNAL", "RESTRICTED_FINANCIAL"] as const) {
      assert.throws(() => defineTool({ ...base, name: "bad", dataClass, audience: "anyone", ...calls({ n: 0 }) }), /only PUBLIC data/);
    }
    assert.throws(() => defineTool({ ...base, name: "bad2", dataClass: "PUBLIC", audience: "anyone", authorize: () => ({ allowed: true }), ...calls({ n: 0 }) }), /cannot define a signed-in authorize/);
  });

  it("anonymous calls fail closed when no anonymous verifier is wired", async () => {
    const reads = { n: 0 };
    const tool = defineTool({ ...base, name: "open", dataClass: "PUBLIC", audience: "anyone", ...calls(reads) });
    const result = await executeToolCall(createToolRegistry("customer", [tool]), anon(), { id: "1", name: "open", arguments: "{}" }, pipelineDeps());
    assert.equal(result.ok, false);
    assert.equal(reads.n, 0);
  });

  it("a session that is no longer valid is refused at execution time (re-verification)", async () => {
    const reads = { n: 0 };
    const tool = defineTool({ ...base, name: "open", dataClass: "PUBLIC", audience: "anyone", ...calls(reads) });
    const result = await executeToolCall(createToolRegistry("customer", [tool]), anon(), { id: "1", name: "open", arguments: "{}" }, pipelineDeps({ verifyAnonymous: async () => false }));
    assert.equal(result.ok, false);
    assert.equal(reads.n, 0);
  });

  it("in the real customer registry exactly the six catalog/policy tools are anonymous-capable and the order tool is not", () => {
    const registry = createCustomerToolRegistry({ catalog: {} as never, policy: () => ({}) as never, orders: async () => ({}) as never });
    const names = registry.descriptors().map((d: { name: string }) => d.name).sort();
    assert.equal(names.length, 7);
    const anonymousCapable = names.filter((n: string) => registry.get(n)!.audience === "anyone");
    assert.deepEqual(anonymousCapable, ["compareProducts", "findProductsWithinBudget", "findSimilarProducts", "getProductDetails", "getStorePolicy", "searchProducts"]);
    assert.equal(registry.get("getMyOrderStatus")!.audience, "signedIn");
    assert.equal(registry.get("getMyOrderStatus")!.dataClass, "CUSTOMER_OWNED");
    for (const n of anonymousCapable) assert.equal(registry.get(n)!.dataClass, "PUBLIC");
  });
});
