import { z } from "@/lib/zod";

/**
 * Track B / AI-1: the provider-independent model interface.
 *
 * Nothing above this file knows a vendor type. A provider adapter maps these shapes to and from its SDK/HTTP API and
 * must (a) honor `signal`, (b) never put credentials or request bodies in anything it throws (the pipeline normalizes
 * errors anyway), and (c) read its own server-side secrets. Replacing a provider touches one adapter and the
 * `NEXORA_AI_PROVIDER` / model profile settings.
 *
 * Capabilities are advertised, not assumed. Streaming is declared here so that adding it later is an additive
 * change; AI-1's pipeline uses non-streaming `generate` only.
 */

export type ProviderCapabilities = Readonly<{
  toolCalling: boolean;
  streaming: boolean;
  structuredOutput: boolean;
}>;

/** What the model is told about a tool: a name, a description and a JSON Schema for its arguments. */
export type ToolDescriptor = Readonly<{
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}>;

export type ProviderToolCall = Readonly<{
  id: string;
  name: string;
  /** Raw JSON text exactly as produced by the model; it is untrusted until the pipeline validates it. */
  arguments: string;
}>;

export type ProviderMessage =
  | Readonly<{ role: "user"; content: string }>
  | Readonly<{ role: "assistant"; content: string; toolCalls?: readonly ProviderToolCall[] }>
  | Readonly<{ role: "tool"; toolCallId: string; name: string; content: string }>;

export type ProviderRequest = Readonly<{
  /** Instructions authored by Nexora only. Never contains user, tool or catalog text. */
  system: string;
  messages: readonly ProviderMessage[];
  tools: readonly ToolDescriptor[];
  /** Model profile name from configuration. */
  model: string;
  maxOutputTokens: number;
}>;

export type ProviderResponse = Readonly<{
  text: string;
  toolCalls: readonly ProviderToolCall[];
  usage: Readonly<{ inputTokens: number; outputTokens: number }>;
  finishReason: "stop" | "tool_calls" | "length" | "other";
}>;

export interface ModelProvider {
  readonly id: string;
  readonly capabilities: ProviderCapabilities;
  generate(request: ProviderRequest, options: { signal: AbortSignal }): Promise<ProviderResponse>;
}

/** Runtime guard for what an adapter returns; a malformed response becomes a `bad_response` error. */
export const providerResponseSchema = z.object({
  text: z.string().max(200_000),
  toolCalls: z
    .array(
      z.object({
        id: z.string().min(1).max(200),
        name: z.string().min(1).max(100),
        arguments: z.string().max(100_000),
      }),
    )
    .max(64),
  usage: z.object({
    inputTokens: z.number().int().min(0).max(100_000_000),
    outputTokens: z.number().int().min(0).max(100_000_000),
  }),
  finishReason: z.enum(["stop", "tool_calls", "length", "other"]),
});
