import type { IntelligenceConfig, ProviderId } from "../config";
import { FakeProvider } from "./fake";
import type { ModelProvider } from "./types";

/**
 * Provider factory. Adding a real adapter means: add its id to `PROVIDER_IDS` in `config.ts`, add a case here, and
 * have the adapter read its own server-side secrets. No commercial provider is selected or implemented in AI-1; the
 * evaluation is in docs/nexora-intelligence-provider-evaluation.md and the choice belongs to the owner.
 */
export function createProvider(config: Pick<IntelligenceConfig, "provider">): ModelProvider {
  const id: ProviderId = config.provider;
  switch (id) {
    case "fake":
      return new FakeProvider();
    case "none":
      throw new Error("No model provider is configured.");
  }
}

export { FakeProvider } from "./fake";
export type { ModelProvider } from "./types";
