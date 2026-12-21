import "server-only";

import { auth } from "@/auth";
import { isAdminRole } from "@/lib/auth-utils";
import type { Prisma } from "@/lib/generated/prisma/client";
import { prisma } from "@/lib/prisma";

/**
 * Admin Core authorization (Phase 6).
 *
 * The role model is deliberately the single `ADMIN` role that already exists. The session role is never authoritative:
 * every check re-reads `User.role` from the database. These three functions are the ONLY places that decide whether
 * somebody is an administrator, so a future permission model (AI-6 will need one) replaces them here instead of in every
 * action:
 *
 *   getAdminActorId()                  -> the acting administrator's id, or null (use at the top of every Server Action)
 *   assertAdminInTransaction(tx, id)   -> re-checks the role INSIDE the mutation's transaction (financial mutations)
 *   withAdminTransaction(fn, options)  -> both of the above around one transaction
 *
 * An actor id, user id, role or permission supplied by a client is never an input to any of them.
 */

export class AdminAuthorizationError extends Error {
  constructor() {
    super("Administrator access is required.");
    this.name = "AdminAuthorizationError";
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The id of the signed-in user IF AND ONLY IF the database says that user is an administrator right now.
 * Returns null for anonymous visitors, ordinary customers, deleted users and demoted administrators.
 */
export async function getAdminActorId(): Promise<string | null> {
  const session = await auth();
  const id = session?.user?.id;
  if (!id || !UUID.test(id)) return null;
  const user = await prisma.user.findUnique({ where: { id }, select: { role: true } });
  return isAdminRole(user?.role) ? id : null;
}

/**
 * Closes the time-of-check/time-of-use gap between `getAdminActorId()` and the mutation: the role is read again inside
 * the transaction with a shared row lock (`FOR SHARE`). A concurrent demotion (an UPDATE of that row) therefore either
 * committed before this read, and the mutation is refused, or has to wait until this transaction ends. Throws
 * AdminAuthorizationError, which rolls the transaction back.
 */
export async function assertAdminInTransaction(tx: Prisma.TransactionClient, actorId: string): Promise<void> {
  if (!UUID.test(actorId)) throw new AdminAuthorizationError();
  const rows = await tx.$queryRaw<Array<{ role: string | null }>>`SELECT "role" FROM "User" WHERE "id" = ${actorId}::uuid FOR SHARE`;
  if (!isAdminRole(rows[0]?.role)) throw new AdminAuthorizationError();
}

/**
 * Authorizes, then runs `fn` in one transaction whose first statement re-validates the administrator. The callback
 * receives the server-derived actor id; it is never taken from a request.
 */
export async function withAdminTransaction<T>(
  fn: (tx: Prisma.TransactionClient, actorId: string) => Promise<T>,
  options?: { isolationLevel?: Prisma.TransactionIsolationLevel; timeout?: number; maxWait?: number },
): Promise<T> {
  const actorId = await getAdminActorId();
  if (!actorId) throw new AdminAuthorizationError();
  return prisma.$transaction(async (tx) => {
    await assertAdminInTransaction(tx, actorId);
    return fn(tx, actorId);
  }, options);
}
