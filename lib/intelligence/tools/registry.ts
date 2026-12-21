import type { AssistantKind } from "../types";
import type { ToolDescriptor } from "../provider/types";
import type { RegisteredTool } from "./define";

/**
 * A registry belongs to exactly ONE assistant. `createToolRegistry` refuses a tool registered for the other
 * assistant, so "a tool that exists for one assistant is not reachable from the other" is true by construction: the
 * Customer registry has no entry named after an Admin tool, `get("adminTool")` is `undefined`, and the descriptor list
 * given to the model contains only that assistant's tools.
 */
export type ToolRegistry = Readonly<{
  assistant: AssistantKind;
  names(): string[];
  get(name: string): RegisteredTool | undefined;
  descriptors(): ToolDescriptor[];
}>;

export function createToolRegistry(assistant: AssistantKind, tools: readonly RegisteredTool[]): ToolRegistry {
  const byName = new Map<string, RegisteredTool>();
  for (const tool of tools) {
    if (tool.assistant !== assistant) {
      throw new Error(`Tool ${tool.name} is registered for the ${tool.assistant} assistant and cannot join the ${assistant} registry`);
    }
    if (byName.has(tool.name)) throw new Error(`Duplicate tool name in the ${assistant} registry: ${tool.name}`);
    byName.set(tool.name, tool);
  }

  return Object.freeze({
    assistant,
    names: () => Array.from(byName.keys()),
    // A Map lookup cannot be tricked by prototype keys such as "constructor" or "__proto__".
    get: (name: string) => byName.get(name),
    descriptors: () =>
      Array.from(byName.values()).map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.parametersJsonSchema })),
  });
}
