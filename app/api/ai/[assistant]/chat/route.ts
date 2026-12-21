import { handleChatPost } from "@/lib/intelligence/http";
import { getIntelligenceHttpDeps } from "@/lib/intelligence/runtime";

// Touches Postgres via Prisma and Auth.js, same requirement as the rest of the app's authenticated API routes.
export const runtime = "nodejs";

/**
 * Track B / AI-1 chat endpoint. All logic (feature flags, same-origin check, server-derived principal, strict body
 * schema, rate limits, the tool pipeline) lives in `lib/intelligence/http.ts`. With the feature flags off this
 * returns 404 before reading the session or the database.
 */
export async function POST(request: Request, { params }: { params: Promise<{ assistant: string }> }) {
  return handleChatPost(getIntelligenceHttpDeps(), (await params).assistant, request);
}
