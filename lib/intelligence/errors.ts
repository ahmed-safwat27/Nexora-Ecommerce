/**
 * Track B / AI-1: provider error normalization.
 *
 * A provider adapter may throw anything (SDK errors with request bodies, HTTP errors with response text, network
 * errors with hostnames). Nothing from such an error is allowed to leave the adapter boundary: `normalizeProviderError`
 * maps it to a closed code and a FIXED message per code. The original message, stack and any headers are discarded.
 */

export const PROVIDER_ERROR_CODES = ["timeout", "rate_limited", "unavailable", "auth", "invalid_request", "bad_response", "unknown"] as const;
export type ProviderErrorCode = (typeof PROVIDER_ERROR_CODES)[number];

const SAFE_MESSAGES: Record<ProviderErrorCode, string> = {
  timeout: "The model provider did not answer in time.",
  rate_limited: "The model provider is rate limiting requests.",
  unavailable: "The model provider is unavailable.",
  auth: "The model provider rejected the server credentials.",
  invalid_request: "The model provider rejected the request.",
  bad_response: "The model provider returned an unusable response.",
  unknown: "The model provider failed.",
};

const RETRYABLE: Record<ProviderErrorCode, boolean> = {
  timeout: true,
  rate_limited: true,
  unavailable: true,
  auth: false,
  invalid_request: false,
  bad_response: false,
  unknown: false,
};

export class ProviderError extends Error {
  readonly code: ProviderErrorCode;
  readonly retryable: boolean;

  constructor(code: ProviderErrorCode) {
    super(SAFE_MESSAGES[code]);
    this.name = "ProviderError";
    this.code = code;
    this.retryable = RETRYABLE[code];
  }
}

const NETWORK_CODES = new Set(["ECONNRESET", "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT", "EPIPE", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT"]);

export function normalizeProviderError(error: unknown): ProviderError {
  if (error instanceof ProviderError) return error;

  if (typeof error === "object" && error !== null) {
    const name = "name" in error ? String(error.name) : "";
    if (name === "AbortError" || name === "TimeoutError") return new ProviderError("timeout");

    const status = "status" in error && typeof error.status === "number" ? error.status : undefined;
    if (status !== undefined) {
      if (status === 408 || status === 504) return new ProviderError("timeout");
      if (status === 429) return new ProviderError("rate_limited");
      if (status === 401 || status === 403) return new ProviderError("auth");
      if (status === 400 || status === 404 || status === 413 || status === 422) return new ProviderError("invalid_request");
      if (status >= 500) return new ProviderError("unavailable");
    }

    const code = "code" in error ? String(error.code) : "";
    if (NETWORK_CODES.has(code)) return new ProviderError("unavailable");
  }

  return new ProviderError("unknown");
}
