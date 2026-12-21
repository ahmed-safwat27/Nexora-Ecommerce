import "server-only";

import { moneyToCents } from "@/lib/commerce/money";
import type { Prisma } from "@/lib/generated/prisma/client";
import type { PaymentProvider, ReconciliationCaseStatus, ReconciliationReason } from "@/lib/generated/prisma/enums";
import { recordAdminAudit } from "@/lib/admin/audit";
import {
  ADMIN_PAGE_SIZE, clampPage, parseDateRange, parseEnumParam, parsePageParam, parseSearchParam, type SearchParams,
} from "@/lib/admin/filters";
import { prisma } from "@/lib/prisma";
import { remainingRefundableCents } from "@/lib/payments/recorded-refund-amounts";
import { RECONCILIATION_CASE_STATUSES, RECONCILIATION_PROVIDERS, RECONCILIATION_REASONS } from "@/lib/validators";

/**
 * Reconciliation Center service (Phase 6): reads for the admin pages and the audited state transitions of a case.
 *
 * Nothing here authorizes by itself. Reads are called only from pages that run `requireAdminPage()` first; every mutation
 * is called from a Server Action with the transaction client and actor id produced by `withAdminTransaction`
 * (lib/admin/authz.ts), so the actor is server-derived and the administrator role is re-checked inside the transaction.
 * A case is closed only through `closeCase`; there is no way to flip a status field alone.
 */

export class CaseError extends Error {
  constructor(readonly code: "CASE_NOT_FOUND" | "CASE_STATE" | "REFUND_REQUIRED" | "LINK_NOT_ALLOWED" | "PAYMENT_NOT_FOUND") {
    super(code);
    this.name = "CaseError";
  }
}

export type CaseStatusFilter = ReconciliationCaseStatus | "ACTIVE" | "ALL";
export type CaseFilters = {
  status: CaseStatusFilter;
  reason?: ReconciliationReason;
  provider?: PaymentProvider;
  from?: Date;
  toExclusive?: Date;
  q: string;
  page: number;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Default view is the work queue: OPEN and UNDER_REVIEW. `status=ALL` shows everything. Unknown values are dropped. */
export function parseCaseFilters(params: SearchParams): CaseFilters {
  const rawStatus = typeof params.status === "string" ? params.status : "";
  const status: CaseStatusFilter = rawStatus === "ALL" ? "ALL" : parseEnumParam(rawStatus, RECONCILIATION_CASE_STATUSES) ?? "ACTIVE";
  const { from, toExclusive } = parseDateRange(params.from, params.to);
  return {
    status,
    reason: parseEnumParam(params.reason, RECONCILIATION_REASONS),
    provider: parseEnumParam(params.provider, RECONCILIATION_PROVIDERS),
    from, toExclusive,
    q: parseSearchParam(params.q),
    page: parsePageParam(params.page),
  };
}

export function buildCaseWhere(filters: CaseFilters): Prisma.PaymentReconciliationCaseWhereInput {
  const and: Prisma.PaymentReconciliationCaseWhereInput[] = [];
  if (filters.status === "ACTIVE") and.push({ status: { in: ["OPEN", "UNDER_REVIEW"] } });
  else if (filters.status !== "ALL") and.push({ status: filters.status });
  if (filters.reason) and.push({ reason: filters.reason });
  if (filters.provider) and.push({ provider: filters.provider });
  if (filters.from || filters.toExclusive) and.push({ createdAt: { ...(filters.from ? { gte: filters.from } : {}), ...(filters.toExclusive ? { lt: filters.toExclusive } : {}) } });
  if (filters.q) {
    const contains = { contains: filters.q, mode: "insensitive" as const };
    and.push({
      OR: [
        { providerPaymentId: contains },
        { providerEventId: contains },
        { payment: { providerPaymentId: contains } },
        { payment: { order: { orderNumber: contains } } },
        ...(UUID.test(filters.q) ? [{ id: filters.q }, { paymentId: filters.q }] : []),
      ],
    });
  }
  return and.length > 0 ? { AND: and } : {};
}

/** Cents already recorded as refunded, per payment, for a bounded set of payments (one grouped query, never one per row). */
export async function recordedRefundCentsByPayment(paymentIds: string[]): Promise<Map<string, number>> {
  if (paymentIds.length === 0) return new Map();
  const groups = await prisma.paymentRefundRecord.groupBy({ by: ["paymentId"], where: { paymentId: { in: paymentIds } }, _sum: { amount: true } });
  return new Map(groups.map((group) => [group.paymentId, group._sum.amount ? moneyToCents(group._sum.amount.toFixed(2)) : 0]));
}

export async function listReconciliationCases(filters: CaseFilters) {
  const where = buildCaseWhere(filters);
  const total = await prisma.paymentReconciliationCase.count({ where });
  const page = clampPage(filters.page, total);
  const items = await prisma.paymentReconciliationCase.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: (page - 1) * ADMIN_PAGE_SIZE,
    take: ADMIN_PAGE_SIZE,
    select: {
      id: true, reason: true, status: true, provider: true, eventStatus: true, providerPaymentId: true, providerEventId: true,
      signedAmount: true, currency: true, createdAt: true, paymentId: true, linkedManually: true,
      payment: { select: { id: true, status: true, amount: true, currency: true, order: { select: { id: true, orderNumber: true } } } },
    },
  });
  const refunded = await recordedRefundCentsByPayment(items.flatMap((item) => (item.paymentId ? [item.paymentId] : [])));
  return {
    page, total, pageSize: ADMIN_PAGE_SIZE,
    items: items.map((item) => {
      const paymentCents = item.payment ? moneyToCents(item.payment.amount.toFixed(2)) : null;
      const refundedCents = item.paymentId ? refunded.get(item.paymentId) ?? 0 : null;
      return { ...item, paymentCents, refundedCents, remainingCents: paymentCents !== null && refundedCents !== null ? remainingRefundableCents(paymentCents, refundedCents) : null };
    }),
  };
}

export async function countOpenReconciliationCases(): Promise<{ open: number; underReview: number; refundReportsAwaiting: number }> {
  const [open, underReview, refundReportsAwaiting] = await Promise.all([
    prisma.paymentReconciliationCase.count({ where: { status: "OPEN" } }),
    prisma.paymentReconciliationCase.count({ where: { status: "UNDER_REVIEW" } }),
    prisma.paymentReconciliationCase.count({ where: { reason: "REFUND_REPORTED", status: { in: ["OPEN", "UNDER_REVIEW"] } } }),
  ]);
  return { open, underReview, refundReportsAwaiting };
}

const actorSelect = { select: { id: true, name: true, email: true } } as const;

export async function getReconciliationCaseDetail(id: string) {
  if (!UUID.test(id)) return null;
  const found = await prisma.paymentReconciliationCase.findUnique({
    where: { id },
    select: {
      id: true, dedupeKey: true, provider: true, reason: true, status: true, eventType: true, eventStatus: true, providerPaymentId: true, providerEventId: true,
      paymentId: true, paymentStatusAtCapture: true, signedAmount: true, currency: true, linkedManually: true, linkedAt: true, linkNote: true,
      reviewedAt: true, resolvedAt: true, resolutionNote: true, createdAt: true,
      linkedBy: actorSelect, reviewedBy: actorSelect, resolvedBy: actorSelect,
      payment: { select: { id: true, provider: true, method: true, status: true, amount: true, currency: true, providerPaymentId: true, paidAt: true, createdAt: true, order: { select: { id: true, orderNumber: true, status: true } } } },
    },
  });
  if (!found) return null;
  const [refunds, audit] = await Promise.all([
    found.paymentId
      ? prisma.paymentRefundRecord.findMany({
          where: { paymentId: found.paymentId }, orderBy: { createdAt: "asc" }, take: 100,
          select: { id: true, amount: true, currency: true, providerRefundReference: true, externalRefundedAt: true, reason: true, createdAt: true, reconciliationCaseId: true, recordedBy: actorSelect },
        })
      : Promise.resolve([]),
    prisma.adminAuditEvent.findMany({
      where: { resourceType: "PaymentReconciliationCase", resourceId: id }, orderBy: { createdAt: "asc" }, take: 100,
      select: { id: true, action: true, metadata: true, createdAt: true, actor: actorSelect },
    }),
  ]);
  const paymentCents = found.payment ? moneyToCents(found.payment.amount.toFixed(2)) : null;
  const refundedCents = refunds.reduce((sum, refund) => sum + moneyToCents(refund.amount.toFixed(2)), 0);
  return {
    ...found, refunds, audit,
    paymentCents, refundedCents,
    remainingCents: paymentCents !== null ? remainingRefundableCents(paymentCents, refundedCents) : null,
    linkedRefundCount: refunds.filter((refund) => refund.reconciliationCaseId === found.id).length,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Transitions. Every function runs on the transaction client from `withAdminTransaction` and writes its audit event on it.
// ---------------------------------------------------------------------------------------------------------------------

async function lockCase(tx: Prisma.TransactionClient, caseId: string) {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "PaymentReconciliationCase" WHERE "id" = ${caseId}::uuid FOR UPDATE`;
  if (rows.length === 0) throw new CaseError("CASE_NOT_FOUND");
  return tx.paymentReconciliationCase.findUniqueOrThrow({ where: { id: caseId }, select: { id: true, status: true, reason: true, provider: true, providerPaymentId: true, paymentId: true, reviewedAt: true } });
}

/** OPEN -> UNDER_REVIEW. */
export async function startCaseReview(tx: Prisma.TransactionClient, actorId: string, caseId: string): Promise<void> {
  const current = await lockCase(tx, caseId);
  if (current.status !== "OPEN") throw new CaseError("CASE_STATE");
  await tx.paymentReconciliationCase.update({ where: { id: caseId }, data: { status: "UNDER_REVIEW", reviewedById: actorId, reviewedAt: new Date() } });
  await recordAdminAudit(tx, { actorId, action: "reconciliation.case_status_changed", resourceType: "PaymentReconciliationCase", resourceId: caseId, metadata: { from: "OPEN", to: "UNDER_REVIEW", reason: current.reason } });
}

export type CloseCaseInput = { caseId: string; outcome: "RESOLVED" | "DISMISSED"; note: string; confirmNoRefund: boolean };

/**
 * OPEN | UNDER_REVIEW -> RESOLVED | DISMISSED, with a mandatory note.
 *
 * A reported refund is the one case where closing could hide an ambiguity, so it is closed in exactly two honest ways:
 *  - RESOLVED only when at least one verified refund record was recorded FOR THIS CASE (the money is then in the books);
 *  - DISMISSED only with the explicit statement that the provider dashboard shows no refund for the payment.
 * There is no way to mark a refund report "resolved" with nothing recorded.
 */
export async function closeCase(tx: Prisma.TransactionClient, actorId: string, input: CloseCaseInput): Promise<void> {
  const current = await lockCase(tx, input.caseId);
  if (current.status !== "OPEN" && current.status !== "UNDER_REVIEW") throw new CaseError("CASE_STATE");
  let linkedRefunds = 0;
  if (current.reason === "REFUND_REPORTED") {
    linkedRefunds = await tx.paymentRefundRecord.count({ where: { reconciliationCaseId: current.id } });
    if (input.outcome === "RESOLVED" && linkedRefunds === 0) throw new CaseError("REFUND_REQUIRED");
    if (input.outcome === "DISMISSED" && (!input.confirmNoRefund || linkedRefunds > 0)) throw new CaseError("REFUND_REQUIRED");
  }
  const now = new Date();
  await tx.paymentReconciliationCase.update({
    where: { id: current.id },
    data: {
      status: input.outcome, resolvedById: actorId, resolvedAt: now, resolutionNote: input.note,
      ...(current.reviewedAt ? {} : { reviewedById: actorId, reviewedAt: now }),
    },
  });
  await recordAdminAudit(tx, {
    actorId, action: input.outcome === "RESOLVED" ? "reconciliation.case_resolved" : "reconciliation.case_dismissed",
    resourceType: "PaymentReconciliationCase", resourceId: current.id,
    metadata: { from: current.status, to: input.outcome, reason: current.reason, note: input.note, linkedRefundCount: linkedRefunds, confirmedNoRefund: input.confirmNoRefund || undefined },
  });
}

/**
 * Manually attach an unlinked case to a payment. This is a human assertion, so it is the strictest operation here:
 * the caller has already required an explicit confirmation and a mandatory explanation (Zod), and the service refuses
 *  - a case that is closed or already linked,
 *  - a payment of another provider,
 *  - a payment that already stores a DIFFERENT provider payment id (that would contradict the provider's own identifier).
 * It changes nothing about the payment or its order: a link is context for the reviewer and the precondition for recording
 * a refund from the case, never a state transition.
 */
export async function linkCaseToPayment(tx: Prisma.TransactionClient, actorId: string, input: { caseId: string; paymentId: string; explanation: string }): Promise<void> {
  const current = await lockCase(tx, input.caseId);
  if ((current.status !== "OPEN" && current.status !== "UNDER_REVIEW") || current.paymentId !== null) throw new CaseError("LINK_NOT_ALLOWED");
  const payment = await tx.payment.findUnique({ where: { id: input.paymentId }, select: { id: true, provider: true, providerPaymentId: true, status: true } });
  if (!payment) throw new CaseError("PAYMENT_NOT_FOUND");
  if (payment.provider !== current.provider) throw new CaseError("LINK_NOT_ALLOWED");
  if (payment.providerPaymentId !== null && payment.providerPaymentId !== current.providerPaymentId) throw new CaseError("LINK_NOT_ALLOWED");
  const now = new Date();
  await tx.paymentReconciliationCase.update({
    where: { id: current.id },
    data: { paymentId: payment.id, linkedManually: true, linkedById: actorId, linkedAt: now, linkNote: input.explanation },
  });
  await recordAdminAudit(tx, { actorId, action: "reconciliation.case_linked", resourceType: "PaymentReconciliationCase", resourceId: current.id, metadata: { paymentId: payment.id, paymentStatus: payment.status, reason: current.reason, explanation: input.explanation } });
}
