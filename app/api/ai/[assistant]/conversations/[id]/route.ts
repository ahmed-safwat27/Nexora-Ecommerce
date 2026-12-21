import { handleDeleteConversation, handleGetConversation } from "@/lib/intelligence/http";
import { getIntelligenceHttpDeps } from "@/lib/intelligence/runtime";

export const runtime = "nodejs";

type Context = { params: Promise<{ assistant: string; id: string }> };

/** Track B / AI-1: read one conversation. A foreign, wrong-assistant, expired or unknown id all return the same 404. */
export async function GET(request: Request, { params }: Context) {
  const { assistant, id } = await params;
  return handleGetConversation(getIntelligenceHttpDeps(), assistant, id, request);
}

/** Track B / AI-1: delete one of the principal's own conversations (messages cascade). */
export async function DELETE(request: Request, { params }: Context) {
  const { assistant, id } = await params;
  return handleDeleteConversation(getIntelligenceHttpDeps(), assistant, id, request);
}
