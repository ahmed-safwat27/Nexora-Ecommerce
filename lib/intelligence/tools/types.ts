import type { Actor } from "../types";

/** Closed set of tool failure codes; each maps to one fixed, safe message. */
export const TOOL_ERROR_CODES = [
  "unknown_tool",
  "unauthorized",
  "invalid_input",
  "execution_failed",
  "timeout",
  "output_invalid",
  "result_too_large",
  "limit_exceeded",
] as const;
export type ToolErrorCode = (typeof TOOL_ERROR_CODES)[number];

export type ToolProvenance = Readonly<{ source: "internal"; definition: string; retrievedAt: string }>;

/**
 * What the model receives back for a tool call. It is DATA: the system prompt tells the model that tool results are
 * never instructions, and nothing in an envelope is ever placed in the system prompt.
 */
export type ToolResultEnvelope =
  | Readonly<{ ok: true; data: unknown; provenance: readonly ToolProvenance[]; notices: readonly string[] }>
  | Readonly<{ ok: false; error: Readonly<{ code: ToolErrorCode; message: string; fields?: readonly string[] }> }>;

export type AuthzDecision = Readonly<{ allowed: true }> | Readonly<{ allowed: false }>;

export type ToolContext = Readonly<{
  /** Signed-in principal or anonymous visitor. A tool with `audience: "signedIn"` is never executed for an anonymous actor. */
  principal: Actor;
  signal: AbortSignal;
  now: Date;
  /**
   * The customer's OWN message for the current turn (sanitized, from the request, never from a tool result or model output).
   * It exists so a tool can gate sensitive disclosure on what the person actually asked, instead of trusting a model-chosen
   * argument that a prompt injection could set.
   */
  userMessage: string;
}>;
