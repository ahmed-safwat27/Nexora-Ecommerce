import { handleAnonymousSessionDelete, handleAnonymousSessionGet } from "@/lib/intelligence/http-anonymous";
import { getIntelligenceHttpDeps } from "@/lib/intelligence/runtime";

export const runtime = "nodejs";

/** Track B / AI-2: read (GET) or erase (DELETE) the visitor's own anonymous chat. Same gating as the chat route. */
export async function GET(request: Request) {
  return handleAnonymousSessionGet(getIntelligenceHttpDeps(), request);
}

export async function DELETE(request: Request) {
  return handleAnonymousSessionDelete(getIntelligenceHttpDeps(), request);
}
