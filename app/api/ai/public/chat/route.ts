import { handleAnonymousChatPost } from "@/lib/intelligence/http-anonymous";
import { getIntelligenceHttpDeps } from "@/lib/intelligence/runtime";

export const runtime = "nodejs";

/**
 * Track B / AI-2 anonymous Customer AI chat. Returns 404 unless NEXORA_AI_ENABLED, NEXORA_AI_CUSTOMER_ENABLED and
 * NEXORA_AI_ANONYMOUS_ENABLED are all on. Identity is only the server-issued HttpOnly cookie. See lib/intelligence/http-anonymous.ts.
 */
export async function POST(request: Request) {
  return handleAnonymousChatPost(getIntelligenceHttpDeps(), request);
}
