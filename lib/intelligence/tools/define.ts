import { z } from "@/lib/zod";

import { AI_LIMITS, isAnonymousActor, type Actor, type AssistantKind, type DataClass, type Principal } from "../types";
import type { AuthzDecision, ToolContext } from "./types";

/**
 * Tool contract (docs/nexora-intelligence.md section 6), implemented.
 *
 * A tool is a thin typed adapter over a DOMAIN SERVICE. `execute` receives only validated input and the
 * server-derived principal; it must call existing services, never Prisma directly and never build SQL. AI-1 allows
 * `effect: "read"` only: no write or draft effect exists before AI-6.
 *
 * `defineTool` captures the generic input/output types in closures and returns an erased `RegisteredTool`, so the
 * registry and pipeline never handle an unvalidated value as typed data.
 */

export type ToolDefinition<TInput, TOutput> = {
  /** `^[a-z][A-Za-z0-9]{2,48}$` (camelCase), unique within the assistant's registry. */
  name: string;
  description: string;
  assistant: AssistantKind;
  /** Must be a strict object schema (`z.strictObject`): unknown keys, such as a smuggled `userId`, are rejected. */
  inputSchema: z.ZodType<TInput>;
  /** The output is validated against this before the model sees it; fields outside it never leave the tool. */
  outputSchema: z.ZodType<TOutput>;
  dataClass: DataClass;
  /**
   * Who may call it. DEFAULT "signedIn" (fail-safe: forgetting the field never exposes a tool to anonymous visitors).
   * "anyone" additionally admits anonymous visitors and is only legal for `dataClass: "PUBLIC"` tools without a custom `authorize`.
   */
  audience?: "anyone" | "signedIn";
  effect: "read";
  /** Human-readable id of the definition/source the data comes from (provenance in the result envelope). */
  provenanceDefinition: string;
  timeoutMs?: number;
  maxResultChars?: number;
  /** Additional authorization beyond the assistant's principal requirement (e.g. a future permission). Runs before execute. */
  authorize?: (args: { principal: Principal; input: TInput }) => AuthzDecision | Promise<AuthzDecision>;
  execute: (context: ToolContext, input: TInput) => Promise<TOutput>;
};

export type InputValidation = { ok: true; value: unknown } | { ok: false; fields: string[] };
export type OutputValidation = { ok: true; value: unknown } | { ok: false };

export type RegisteredTool = Readonly<{
  name: string;
  description: string;
  assistant: AssistantKind;
  dataClass: DataClass;
  audience: "anyone" | "signedIn";
  effect: "read";
  provenanceDefinition: string;
  timeoutMs: number | undefined;
  maxResultChars: number;
  parametersJsonSchema: Record<string, unknown>;
  validateInput(raw: unknown): InputValidation;
  authorize(actor: Actor, input: unknown): Promise<AuthzDecision>;
  execute(context: ToolContext, input: unknown): Promise<unknown>;
  validateOutput(output: unknown): OutputValidation;
}>;

const TOOL_NAME = /^[a-z][A-Za-z0-9]{2,48}$/;

export function defineTool<TInput, TOutput>(definition: ToolDefinition<TInput, TOutput>): RegisteredTool {
  if (!TOOL_NAME.test(definition.name)) throw new Error(`Invalid tool name: ${definition.name}`);
  if (definition.effect !== "read") throw new Error(`Tool ${definition.name}: only effect "read" exists before AI-6`);

  const audience = definition.audience ?? "signedIn";
  if (audience === "anyone") {
    if (definition.dataClass !== "PUBLIC") throw new Error(`Tool ${definition.name}: only PUBLIC data may be available to anonymous visitors`);
    if (definition.authorize) throw new Error(`Tool ${definition.name}: an anonymous-capable tool cannot define a signed-in authorize rule`);
  }

  const parametersJsonSchema = z.toJSONSchema(definition.inputSchema, { target: "draft-7", io: "input" }) as Record<string, unknown>;
  if (parametersJsonSchema.type !== "object" || parametersJsonSchema.additionalProperties !== false) {
    throw new Error(`Tool ${definition.name}: inputSchema must be a strict object schema (z.strictObject)`);
  }
  delete parametersJsonSchema.$schema;

  return Object.freeze({
    name: definition.name,
    description: definition.description,
    assistant: definition.assistant,
    dataClass: definition.dataClass,
    audience,
    effect: definition.effect,
    provenanceDefinition: definition.provenanceDefinition,
    timeoutMs: definition.timeoutMs,
    maxResultChars: definition.maxResultChars ?? AI_LIMITS.defaultMaxToolResultChars,
    parametersJsonSchema,
    validateInput(raw: unknown): InputValidation {
      const parsed = definition.inputSchema.safeParse(raw);
      if (parsed.success) return { ok: true, value: parsed.data };
      // Field NAMES only: never echo the offending values back to the model.
      const fields = Array.from(new Set(parsed.error.issues.map((issue) => {
        const path = issue.path.join(".");
        if (issue.code === "unrecognized_keys") return `${path ? `${path}.` : ""}(unrecognized key)`;
        return path || "(root)";
      }))).slice(0, 8);
      return { ok: false, fields };
    },
    async authorize(actor: Actor, input: unknown): Promise<AuthzDecision> {
      if (isAnonymousActor(actor)) return audience === "anyone" ? { allowed: true } : { allowed: false };
      if (!definition.authorize) return { allowed: true };
      return definition.authorize({ principal: actor satisfies Principal, input: input as TInput });
    },
    execute(context: ToolContext, input: unknown): Promise<unknown> {
      return definition.execute(context, input as TInput);
    },
    validateOutput(output: unknown): OutputValidation {
      const parsed = definition.outputSchema.safeParse(output);
      return parsed.success ? { ok: true, value: parsed.data } : { ok: false };
    },
  });
}
