import { handleListConversations } from "@/lib/intelligence/http";
import { getIntelligenceHttpDeps } from "@/lib/intelligence/runtime";

export const runtime = "nodejs";

/** Track B / AI-1: the signed-in principal's own conversations for this assistant. */
export async function GET(request: Request, { params }: { params: Promise<{ assistant: string }> }) {
  return handleListConversations(getIntelligenceHttpDeps(), (await params).assistant, request);
}
