import type { Prisma } from "@/lib/generated/prisma/client";

/**
 * Admin audit trail (Phase 6).
 *
 * Every successful sensitive admin mutation writes exactly one durable `AdminAuditEvent` through this helper, on the SAME
 * transaction client as the mutation, so an insert that fails rolls the mutation back instead of leaving an unaudited
 * change. The actor is always the server-derived administrator id (see lib/admin/authz.ts).
 *
 * Metadata is a small, flat, JSON-safe record. It must never carry secrets, HMACs, raw callback bodies, full addresses or
 * customer contact data; `sanitizeAuditMetadata` enforces that by dropping any key that looks sensitive and by bounding
 * every value, so a careless caller cannot put one in by accident.
 */
export const ADMIN_AUDIT_ACTIONS = [
  "product.created", "product.updated", "product.archived", "product.deleted",
  "category.created", "category.updated", "category.archived",
  "coupon.created", "coupon.updated",
  "inventory.adjusted",
  "order.status_changed",
  "payment.cod_collected",
  "payment.refund_recorded", "payment.status_changed_by_refund",
  "reconciliation.case_status_changed", "reconciliation.case_linked", "reconciliation.case_resolved", "reconciliation.case_dismissed",
  // Phase 8: customer support. Metadata is ids and enum codes only, never message text (see lib/support/service.ts).
  "support.admin_replied", "support.status_changed",
] as const;
export type AdminAuditAction = (typeof ADMIN_AUDIT_ACTIONS)[number];

export type AuditValue = string | number | boolean | null;
export type AuditMetadata = Record<string, AuditValue | undefined>;

// Keys that must never reach the audit trail. Matched case-insensitively against the key name.
const SENSITIVE_KEY = /(secret|hmac|token|password|passwd|authorization|credential|payload|rawbody|body|address|phone|email|card|pan\b)/i;
const MAX_STRING = 500;

export function sanitizeAuditMetadata(metadata: AuditMetadata | undefined): Record<string, AuditValue> | undefined {
  if (!metadata) return undefined;
  const clean: Record<string, AuditValue> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (value === undefined || SENSITIVE_KEY.test(key)) continue;
    if (typeof value === "string") clean[key] = value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…` : value;
    else if (typeof value === "number") clean[key] = Number.isFinite(value) ? value : null;
    else clean[key] = value;
  }
  return Object.keys(clean).length > 0 ? clean : undefined;
}

export type AuditInput = {
  actorId: string;
  action: AdminAuditAction;
  resourceType: "Product" | "Category" | "Coupon" | "ProductVariant" | "Order" | "Payment" | "PaymentReconciliationCase" | "SupportConversation";
  resourceId: string;
  metadata?: AuditMetadata;
};

export async function recordAdminAudit(tx: Prisma.TransactionClient, input: AuditInput): Promise<void> {
  await recordAdminAuditEvent(tx, input);
}

/** Same as `recordAdminAudit`, and returns the id of the persisted event: a stable, server-derived identity other records can reference. */
export async function recordAdminAuditEvent(tx: Prisma.TransactionClient, input: AuditInput): Promise<string> {
  const event = await tx.adminAuditEvent.create({
    data: {
      actorId: input.actorId,
      action: input.action,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      metadata: sanitizeAuditMetadata(input.metadata),
    },
    select: { id: true },
  });
  return event.id;
}
