import "server-only";

import { DISABLED_CONFIG, parseIntelligenceConfig, type IntelligenceConfig } from "./config";

/**
 * Server-only binding of the Intelligence configuration to `process.env`. Parsed once per process and memoized.
 * A configuration problem disables the feature (fail closed) and is logged once with the issue list, which names
 * variables and rules but never values.
 */
let cached: IntelligenceConfig | undefined;

export function getIntelligenceConfig(): IntelligenceConfig {
  if (cached) return cached;
  const parsed = parseIntelligenceConfig(process.env);
  if (!parsed.ok) {
    console.error("ai.config.invalid: Nexora Intelligence is disabled because its configuration is invalid.", parsed.issues);
    cached = DISABLED_CONFIG;
  } else {
    cached = parsed.config;
  }
  return cached;
}

/** The canonical public URL of the deployment (Track A's variable; read here only). */
export function getCanonicalAppUrl(): string | undefined {
  return process.env.NEXT_PUBLIC_APP_URL;
}
