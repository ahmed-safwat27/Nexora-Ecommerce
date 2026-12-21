import { reportServerError } from "@/lib/observability";
import type { ProviderToolCall } from "../provider/types";
import { AI_LIMITS, isAnonymousActor, type Actor, type AnonymousPrincipal, type Principal } from "../types";
import type { ToolRegistry } from "./registry";
import type { ToolErrorCode, ToolResultEnvelope } from "./types";

/**
 * The tool execution pipeline. For one model-requested call, in this exact order:
 *
 *   0. the principal's assistant must equal the registry's assistant            (no data access)
 *   1. resolve the tool in THIS assistant's registry only                       (no data access)
 *   1b. an anonymous visitor may only use tools whose audience is "anyone"      (no data access)
 *   2. re-verify the principal against the database                             (no data access of the tool)
 *   3. validate the raw JSON arguments against the tool's strict input schema   (no data access)
 *   4. tool-level authorization (`authorize`)                                   (no data access)
 *   5. execute with a timeout                                                   (the ONLY step that reads domain data)
 *   6. validate the output against the tool's output schema
 *   7. enforce the result size limit and wrap in the provenance envelope
 *   8. record a usage row (metadata only)
 *
 * Every failure becomes a `{ ok: false, error }` envelope with a fixed message; raw errors are logged by class and
 * code only and never reach the model or the user. Because steps 0 to 4 all precede step 5, a request that fails
 * authorization or validation cannot touch a domain service: tests assert that with spies.
 */

export type PipelineDeps = Readonly<{
  verifyPrincipal: (principal: Principal) => Promise<boolean>;
  /** AI-2: re-verifies an anonymous session (exists, unexpired). When absent, anonymous calls are rejected (fail closed). */
  verifyAnonymous?: (principal: AnonymousPrincipal) => Promise<boolean>;
  recordToolUsage: (entry: { toolName: string; outcome: "SUCCESS" | "TOOL_REJECTED" | "TOOL_ERROR"; errorCode?: string; latencyMs: number }) => Promise<void>;
  now: () => Date;
  defaultTimeoutMs: number;
}>;

const MESSAGES: Record<ToolErrorCode, string> = {
  unknown_tool: "That tool is not available.",
  unauthorized: "You are not allowed to use that tool.",
  invalid_input: "The tool arguments were not valid.",
  execution_failed: "The tool could not complete the request.",
  timeout: "The tool took too long to answer.",
  output_invalid: "The tool returned an unusable result.",
  result_too_large: "The tool result was too large to return.",
  limit_exceeded: "Too many tool calls were requested at once.",
};

const REJECTED: ReadonlySet<ToolErrorCode> = new Set(["unknown_tool", "unauthorized", "invalid_input", "limit_exceeded"]);

function failure(code: ToolErrorCode, fields?: readonly string[]): ToolResultEnvelope {
  return { ok: false, error: { code, message: MESSAGES[code], ...(fields && fields.length > 0 ? { fields } : {}) } };
}

export function rejectToolCall(code: ToolErrorCode): ToolResultEnvelope {
  return failure(code);
}

class ToolTimeout extends Error {
  constructor() {
    super("tool timeout");
    this.name = "ToolTimeout";
  }
}

export async function executeToolCall(
  registry: ToolRegistry,
  principal: Actor,
  call: ProviderToolCall,
  deps: PipelineDeps,
  userMessage = "",
): Promise<ToolResultEnvelope> {
  const started = Date.now();
  const toolName = registry.get(call.name)?.name ?? "(unknown)";

  const finish = async (envelope: ToolResultEnvelope, errorCode?: ToolErrorCode): Promise<ToolResultEnvelope> => {
    const outcome = envelope.ok ? "SUCCESS" : REJECTED.has(errorCode as ToolErrorCode) ? "TOOL_REJECTED" : "TOOL_ERROR";
    await deps.recordToolUsage({ toolName, outcome, errorCode, latencyMs: Date.now() - started });
    return envelope;
  };
  const reject = (code: ToolErrorCode, fields?: readonly string[]) => finish(failure(code, fields), code);

  // 0. assistant boundary
  if (principal.assistant !== registry.assistant) return reject("unauthorized");

  // 1. registry lookup (this assistant only)
  const tool = registry.get(call.name);
  if (!tool) return reject("unknown_tool");

  // 1b. audience: an anonymous visitor reaches PUBLIC tools only; this precedes every database access
  if (isAnonymousActor(principal) && tool.audience !== "anyone") return reject("unauthorized");

  // 2. fresh principal verification
  let verified = false;
  try {
    verified = isAnonymousActor(principal) ? (deps.verifyAnonymous ? await deps.verifyAnonymous(principal) : false) : await deps.verifyPrincipal(principal);
  } catch (error) {
    reportServerError("ai.tool.verify_failed", { assistant: registry.assistant, tool: tool.name }, error);
    return reject("execution_failed");
  }
  if (!verified) return reject("unauthorized");

  // 3. argument validation
  if (typeof call.arguments !== "string" || call.arguments.length > AI_LIMITS.maxToolArgumentChars) return reject("invalid_input");
  let rawArguments: unknown;
  try {
    rawArguments = call.arguments.trim() === "" ? {} : JSON.parse(call.arguments);
  } catch {
    return reject("invalid_input");
  }
  if (typeof rawArguments !== "object" || rawArguments === null || Array.isArray(rawArguments)) return reject("invalid_input");
  const input = tool.validateInput(rawArguments);
  if (!input.ok) return reject("invalid_input", input.fields);

  // 4. tool-level authorization
  try {
    const decision = await tool.authorize(principal, input.value);
    if (!decision.allowed) return reject("unauthorized");
  } catch (error) {
    reportServerError("ai.tool.authorize_failed", { assistant: registry.assistant, tool: tool.name }, error);
    return reject("execution_failed");
  }

  // 5. execution with timeout
  const controller = new AbortController();
  const timeoutMs = tool.timeoutMs ?? deps.defaultTimeoutMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let output: unknown;
  try {
    const deadline = new Promise<never>((_, rejectDeadline) => {
      timer = setTimeout(() => {
        controller.abort();
        rejectDeadline(new ToolTimeout());
      }, timeoutMs);
    });
    const run = tool.execute({ principal, signal: controller.signal, now: deps.now(), userMessage }, input.value);
    run.catch(() => undefined);
    output = await Promise.race([run, deadline]);
  } catch (error) {
    if (error instanceof ToolTimeout) return reject("timeout");
    reportServerError("ai.tool.execute_failed", { assistant: registry.assistant, tool: tool.name }, error);
    return reject("execution_failed");
  } finally {
    if (timer) clearTimeout(timer);
  }

  // 6. output validation
  const validated = tool.validateOutput(output);
  if (!validated.ok) {
    reportServerError("ai.tool.output_invalid", { assistant: registry.assistant, tool: tool.name }, new Error("output_invalid"));
    return reject("output_invalid");
  }

  // 7. size limit and envelope
  let serialized: string;
  try {
    serialized = JSON.stringify(validated.value);
  } catch {
    return reject("output_invalid");
  }
  if (serialized === undefined || serialized.length > tool.maxResultChars) return reject("result_too_large");

  return finish({
    ok: true,
    data: validated.value,
    provenance: [{ source: "internal", definition: tool.provenanceDefinition, retrievedAt: deps.now().toISOString() }],
    notices: [],
  });
}

/** The text handed to the model for a tool result. Always JSON, always a data object. */
export function serializeEnvelope(envelope: ToolResultEnvelope): string {
  return JSON.stringify(envelope);
}
