import type { ProviderMessage, ProviderRequest } from "./provider/types";
import type { ToolRegistry } from "./tools/registry";
import { buildSystemPrompt } from "./prompts";
import type { ChatLocale } from "./types";
import type { ResolvedPageContext } from "./services/page-context";

/**
 * Assemble the first provider request of a turn: Nexora-authored system text, the bounded stored history (USER and
 * ASSISTANT text only; tool results are never replayed, so business facts are re-fetched each turn), the new user
 * message, and the tool descriptors of THIS assistant's registry only.
 */
export function buildInitialRequest(args: {
  registry: ToolRegistry;
  locale: ChatLocale;
  model: string;
  maxOutputTokens: number;
  history: ReadonlyArray<{ role: "USER" | "ASSISTANT"; content: string }>;
  userText: string;
  /** AI-2: customer-surface options. `pageContext` is a server-verified identifier only (see services/page-context.ts). */
  customer?: { customerAi: boolean; anonymous: boolean; pageContext: ResolvedPageContext | null };
}): ProviderRequest {
  const messages: ProviderMessage[] = args.history.map((item) =>
    item.role === "USER" ? { role: "user", content: item.content } : { role: "assistant", content: item.content },
  );
  // Current page: ONE fresh note per turn, built from a server-verified `{ type, slug }` (slug charset is [a-z0-9-]). It carries no
  // catalog text; the model reads product facts only through the tools. Because it is rebuilt every turn from the CURRENT page, a
  // customer who moves to another product replaces the old context, and nothing about the previous page is carried over.
  if (args.customer?.pageContext) {
    const { type, slug } = args.customer.pageContext;
    messages.push({
      role: "user",
      content: `[Nexora page context, verified by the server. The customer is currently viewing the ${type} page "${slug}". This is the only current page; earlier messages may be about other pages. Use the tools to read its facts.]`,
    });
  }
  messages.push({ role: "user", content: args.userText });

  return {
    system: buildSystemPrompt(args.registry.assistant, args.locale, { customerAi: args.customer?.customerAi, anonymous: args.customer?.anonymous }),
    messages,
    tools: args.registry.descriptors(),
    model: args.model,
    maxOutputTokens: args.maxOutputTokens,
  };
}
