import { ProviderError, type ProviderErrorCode, PROVIDER_ERROR_CODES } from "../errors";
import type { ModelProvider, ProviderCapabilities, ProviderRequest, ProviderResponse } from "./types";

/**
 * Deterministic provider for tests and for the feature-flagged development chat. It never makes a network call and
 * needs no credential. It is refused in production by `parseIntelligenceConfig`.
 *
 * Two ways to drive it:
 *  1. `new FakeProvider({ script })`: the test supplies a function that sees the full request (including whatever the
 *     pipeline put in it) and returns the response, or throws.
 *  2. The default behavior, a tiny directive language read from the LAST USER message only:
 *       [[tool:NAME {"json":"args"}]]  request that tool call (one round), then summarize the tool result
 *       [[error:CODE]]                 throw a ProviderError (timeout, rate_limited, unavailable, auth, ...)
 *       [[hang]]                       never answer (exercises the timeout path)
 *       [[markup]]                     answer with HTML and Markdown links/images (exercises sanitization)
 *       [[big]]                        answer with a very long text (exercises truncation)
 *     Anything else gets a fixed reply that quotes the message prefix.
 *
 * The directives let a test act as a "misbehaving model": the point of the security tests is that the backend, not
 * the model's good behavior, decides what is allowed.
 */

export type FakeScript = (request: ProviderRequest, context: { signal: AbortSignal; callIndex: number }) => ProviderResponse | Promise<ProviderResponse>;

const CAPABILITIES: ProviderCapabilities = Object.freeze({ toolCalling: true, streaming: false, structuredOutput: false });
const TOOL_DIRECTIVE = /\[\[tool:([A-Za-z0-9_]{1,64})(?:\s+(\{[\s\S]*?\}))?\s*\]\]/;
const ERROR_DIRECTIVE = /\[\[error:([a-z_]{1,32})\]\]/;

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function inputChars(request: ProviderRequest): number {
  let total = request.system.length;
  for (const message of request.messages) total += message.content.length;
  return total;
}

function reply(request: ProviderRequest, text: string, toolCalls: ProviderResponse["toolCalls"] = []): ProviderResponse {
  return {
    text,
    toolCalls,
    usage: { inputTokens: estimateTokens("x".repeat(inputChars(request))), outputTokens: estimateTokens(text) },
    finishReason: toolCalls.length > 0 ? "tool_calls" : "stop",
  };
}

export class FakeProvider implements ModelProvider {
  readonly id = "fake";
  readonly capabilities = CAPABILITIES;
  /** Every request received, in order (tests inspect what the pipeline sent). */
  readonly requests: ProviderRequest[] = [];
  private readonly script?: FakeScript;

  constructor(options: { script?: FakeScript } = {}) {
    this.script = options.script;
  }

  async generate(request: ProviderRequest, options: { signal: AbortSignal }): Promise<ProviderResponse> {
    const callIndex = this.requests.length;
    this.requests.push(request);
    if (this.script) return this.script(request, { signal: options.signal, callIndex });
    return this.defaultBehavior(request, options.signal);
  }

  private async defaultBehavior(request: ProviderRequest, signal: AbortSignal): Promise<ProviderResponse> {
    const last = request.messages[request.messages.length - 1];

    if (last?.role === "tool") {
      return reply(request, `Tool ${last.name} returned: ${last.content.slice(0, 300)}`);
    }

    const text = last?.role === "user" ? last.content : "";

    const errorMatch = ERROR_DIRECTIVE.exec(text);
    if (errorMatch) {
      const code = errorMatch[1] as ProviderErrorCode;
      throw new ProviderError((PROVIDER_ERROR_CODES as readonly string[]).includes(code) ? code : "unknown");
    }

    if (text.includes("[[hang]]")) {
      await new Promise<never>((_, reject) => {
        signal.addEventListener("abort", () => reject(new ProviderError("timeout")), { once: true });
      });
    }

    const toolMatch = TOOL_DIRECTIVE.exec(text);
    if (toolMatch) {
      return reply(request, "", [{ id: `call_${request.messages.length}`, name: toolMatch[1], arguments: toolMatch[2] ?? "{}" }]);
    }

    if (text.includes("[[markup]]")) {
      return reply(
        request,
        'Hello <script>alert(1)</script><img src=x onerror=alert(1)> [click me](javascript:alert(1)) ![pixel](https://evil.example/p.png) done\u202E',
      );
    }

    if (text.includes("[[big]]")) return reply(request, "x".repeat(20_000));

    return reply(request, `Fake assistant reply to: ${text.slice(0, 80)}`);
  }
}
