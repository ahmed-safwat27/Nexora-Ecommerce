import { z } from "@/lib/zod";

import { defineTool } from "../tools/define";
import { createToolRegistry, type ToolRegistry } from "../tools/registry";

/**
 * The ADMIN assistant's tool registry. AI-1 ships one harmless read-only sample; analytics, inventory and purchasing
 * tools are AI-3/AI-4 scope and need approved metric definitions first. Nothing here reads a business table.
 *
 * `getAssistantStatus` reports only what the server already established (that the call is an admin assistant call and
 * the current server time). It exists to prove that the Admin registry is separate, that the pipeline authorizes an
 * administrator, and that the Customer registry cannot reach it. Data class INTERNAL.
 */
export const getAssistantStatusTool = defineTool({
  name: "getAssistantStatus",
  description: "Returns the assistant mode (read-only) and the current server time. Use it to confirm the assistant is working.",
  assistant: "admin",
  inputSchema: z.strictObject({}),
  outputSchema: z.strictObject({
    assistant: z.literal("admin"),
    readOnly: z.literal(true),
    serverTimeUtc: z.string(),
  }),
  dataClass: "INTERNAL",
  effect: "read",
  provenanceDefinition: "server clock",
  async execute(context) {
    return { assistant: "admin" as const, readOnly: true as const, serverTimeUtc: context.now.toISOString() };
  },
});

export function createAdminToolRegistry(): ToolRegistry {
  return createToolRegistry("admin", [getAssistantStatusTool]);
}
