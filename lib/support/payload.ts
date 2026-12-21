import { createHash } from "node:crypto";

/**
 * Idempotency payload hash. A support message carries an operation identity (a UUID chosen by the submitting form) that the
 * database scopes to the AUTHOR (UNIQUE (senderId, idempotencyKey)). The hash binds that identity to WHAT was submitted, so
 * the same key can be replayed safely (same hash -> the stored result is returned) but can never be reused for different
 * content (different hash -> IDEMPOTENCY_CONFLICT, nothing stored).
 *
 * The hash covers the operation kind, the target conversation (replies) or the subject, category and related order
 * (creation), and the normalized text. It never includes an actor id or a time, so a legitimate retry hashes identically.
 * Server-only (node:crypto); the hash is stored in `SupportMessage.payloadHash` and is not a secret.
 */

export type PayloadDescription =
  | { op: "create"; subject: string; category: string; relatedOrderId: string | null; content: string }
  | { op: "reply"; conversationId: string; content: string };

export function payloadHash(payload: PayloadDescription): string {
  // Fixed key order and a length-prefixed encoding: no ambiguity between ("ab","c") and ("a","bc").
  const parts = payload.op === "create"
    ? ["create", payload.subject, payload.category, payload.relatedOrderId ?? "", payload.content]
    : ["reply", payload.conversationId.toLowerCase(), payload.content];
  const hash = createHash("sha256");
  for (const part of parts) {
    hash.update(String(Buffer.byteLength(part, "utf8")));
    hash.update(":");
    hash.update(part, "utf8");
    hash.update("|");
  }
  return hash.digest("hex");
}
