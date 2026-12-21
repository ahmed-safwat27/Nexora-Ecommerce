import { z } from "@/lib/zod";

import { isAdminRole } from "@/lib/auth-utils";
import { mintPrincipal, type AssistantKind, type Principal } from "./types";

/**
 * Track B / AI-1: server-derived identity.
 *
 * The Principal is built from (a) the Auth.js session's user id and (b) a FRESH database read of that user's role,
 * exactly as `requireAdminPage` and the admin API routes do. The JWT's `role` claim, any request header, any body
 * field and anything the model says are never consulted. `verifyPrincipal` repeats the database check for every tool
 * execution so that a role revoked mid-conversation takes effect on the next tool call.
 *
 * Customer assistant: any signed-in user that still exists (an administrator may shop). Anonymous visitors are not
 * supported in AI-1 (deferred to AI-2: they need a public route and a session-bound conversation design).
 * Admin assistant: only a user whose database role passes `isAdminRole`.
 */

export type FindUserRole = (userId: string) => Promise<string | null | undefined>;

export type PrincipalResolution =
  | { ok: true; principal: Principal }
  | { ok: false; status: 401 | 403; code: "unauthenticated" | "forbidden" };

const userIdSchema = z.string().uuid();

export async function resolvePrincipal(
  assistant: AssistantKind,
  sessionUserId: string | null | undefined,
  findUserRole: FindUserRole,
): Promise<PrincipalResolution> {
  const parsedId = userIdSchema.safeParse(sessionUserId);
  if (!parsedId.success) return { ok: false, status: 401, code: "unauthenticated" };

  const role = await findUserRole(parsedId.data);
  // A deleted user with a still-valid JWT has no row: treat as signed out.
  if (role === null || role === undefined) return { ok: false, status: 401, code: "unauthenticated" };

  if (assistant === "admin" && !isAdminRole(role)) return { ok: false, status: 403, code: "forbidden" };

  return { ok: true, principal: mintPrincipal(assistant, parsedId.data) };
}

/** Re-checks a principal against the database. Called before every tool execution. */
export async function verifyPrincipal(principal: Principal, findUserRole: FindUserRole): Promise<boolean> {
  const role = await findUserRole(principal.userId);
  if (role === null || role === undefined) return false;
  return principal.assistant === "admin" ? isAdminRole(role) : true;
}
