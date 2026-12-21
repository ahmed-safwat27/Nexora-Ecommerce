import "server-only";

import { notifyRefundRecorded } from "@/lib/notifications/events";
import { centsToMoney, moneyToCents } from "@/lib/commerce/money";
import type { Prisma } from "@/lib/generated/prisma/client";
import type { PaymentStatus } from "@/lib/generated/prisma/enums";
import { recordAdminAudit } from "@/lib/admin/audit";
import { evaluateRefund, parseRefundAmountCents, REFUND_ELIGIBLE_STATUSES, remainingRefundableCents, RefundError } from "@/lib/payments/recorded-refund-amounts";

/**
 * Verified external refund recording (Phase 6).
 *
 * What this is: the persistence of a fact an administrator established OUTSIDE Nexora, by looking at the Paymob dashboard.
 * What this is not: it never calls Paymob, never executes or initiates a refund, never reads a refund amount from a
 * webhook, and never touches the order, inventory, coupons or cart. Refunding and cancelling are separate business
 * operations; recording a refund leaves the Order and every stock level exactly as they were.
 *
 * Concurrency: the Payment row is locked (`SELECT ... FOR UPDATE`) before the recorded refunds are summed, so two requests
 * competing for the remaining refundable amount run one after the other and the second sees the first one's record. The
 * unique idempotency key and the unique provider reference are the database-level backstops.
 *
 * Atomicity: the refund record, the payment status change and the audit events are written on one transaction client;
 * any failure (including the audit insert) rolls all of it back.
 *
 * Operation identity (Phase 6.1): a refund is recorded under a SERVER-ISSUED operation id (`PaymentRefundOperation`). The id
 * is opened explicitly (`openRefundOperation`), becomes the refund record's `idempotencyKey`, and is consumed in the same
 * transaction as the record. A browser can therefore not mint an identity by reloading a page: an id the server did not
 * issue for this payment is refused, a retry of a consumed id returns the original result, and the same id with different
 * operation data is refused. The id is an identity only; authorization is still the database role, checked by the caller and
 * again inside the transaction. A genuinely new partial refund is a new operation.
 */

export type RecordRefundInput = {
  paymentId: string;
  /** Money string, for example "125.50". */
  amount: string;
  currency: string;
  reason: string;
  providerRefundReference?: string;
  externalRefundedAt?: Date;
  /** The id of an operation this payment has open (`openRefundOperation`), or of the operation that already produced a record. */
  operationId: string;
  /** Link the refund to the reconciliation case it settles. The case must already be linked to this payment. */
  caseId?: string;
};

export type RefundSummary = { paymentCents: number; refundedCents: number; remainingCents: number; status: PaymentStatus };
export type RecordRefundResult = { outcome: "recorded" | "duplicate"; refundId: string; summary: RefundSummary };

function isUniqueViolation(error: unknown, fragment: string): boolean {
  if (!(error instanceof Error) || !("code" in error) || error.code !== "P2002") return false;
  try { return JSON.stringify("meta" in error ? error.meta : "").includes(fragment); } catch { return false; }
}

/** Sum of the persisted refund records, in integer cents. Decimal values are only ever handled through their string form. */
export async function sumRecordedRefundCents(tx: Pick<Prisma.TransactionClient, "paymentRefundRecord">, paymentId: string): Promise<number> {
  const total = await tx.paymentRefundRecord.aggregate({ where: { paymentId }, _sum: { amount: true } });
  return total._sum.amount ? moneyToCents(total._sum.amount.toFixed(2)) : 0;
}

export type OpenRefundOperation = { operationId: string; openedAt: Date; reused: boolean };

/** The payment's currently open refund operation, if any (read only; opening is a separate, explicit, authorized step). */
export async function getOpenRefundOperation(db: Pick<Prisma.TransactionClient, "paymentRefundOperation">, paymentId: string): Promise<{ id: string; openedAt: Date } | null> {
  return db.paymentRefundOperation.findFirst({ where: { paymentId, consumedAt: null }, select: { id: true, openedAt: true } });
}

/**
 * Open (or return the already open) refund-recording operation for a payment. Idempotent: calling it twice, from two
 * browser tabs or by two administrators, returns the same operation, because at most one is open per payment (partial
 * unique index) and the payment row is locked while deciding. Only a payment that can currently accept a refund record
 * gets one. No audit event: opening an operation changes no financial state.
 */
export async function openRefundOperation(tx: Prisma.TransactionClient, actorId: string, paymentId: string): Promise<OpenRefundOperation> {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Payment" WHERE "id" = ${paymentId}::uuid FOR UPDATE`;
  if (locked.length === 0) throw new RefundError("PAYMENT_NOT_FOUND");
  const payment = await tx.payment.findUniqueOrThrow({ where: { id: paymentId }, select: { id: true, provider: true, status: true } });
  if (payment.provider !== "PAYMOB" || !(REFUND_ELIGIBLE_STATUSES as readonly string[]).includes(payment.status)) throw new RefundError("INELIGIBLE_PAYMENT");
  const open = await getOpenRefundOperation(tx, payment.id);
  if (open) return { operationId: open.id, openedAt: open.openedAt, reused: true };
  const created = await tx.paymentRefundOperation.create({ data: { paymentId: payment.id, openedById: actorId }, select: { id: true, openedAt: true } });
  return { operationId: created.id, openedAt: created.openedAt, reused: false };
}

const sameInstant = (a: Date | null | undefined, b: Date | null | undefined) => (a?.getTime() ?? null) === (b?.getTime() ?? null);

export async function recordVerifiedRefund(tx: Prisma.TransactionClient, actorId: string, input: RecordRefundInput): Promise<RecordRefundResult> {
  const amountCents = parseRefundAmountCents(input.amount);

  // Serialize every refund of this payment (and any other writer that locks it) from here to commit.
  const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Payment" WHERE "id" = ${input.paymentId}::uuid FOR UPDATE`;
  if (locked.length === 0) throw new RefundError("PAYMENT_NOT_FOUND");

  const payment = await tx.payment.findUniqueOrThrow({
    where: { id: input.paymentId },
    select: { id: true, provider: true, status: true, amount: true, currency: true, order: { select: { id: true, orderNumber: true, userId: true } } },
  });
  const paymentCents = moneyToCents(payment.amount.toFixed(2));

  // A retry of an already-recorded operation is a success that records nothing, provided it is the SAME operation: the same
  // payment, amount, currency, provider reference, external date and case. (The free-text verification note is evidence,
  // not identity, so a retry may fix a typo in it.) Checked before eligibility so a retry still succeeds once the payment
  // has become fully REFUNDED.
  const existing = await tx.paymentRefundRecord.findUnique({ where: { idempotencyKey: input.operationId } });
  if (existing) {
    const same = existing.paymentId === payment.id && moneyToCents(existing.amount.toFixed(2)) === amountCents && existing.currency === input.currency.toUpperCase()
      && (existing.providerRefundReference ?? null) === (input.providerRefundReference ?? null) && sameInstant(existing.externalRefundedAt, input.externalRefundedAt)
      && (existing.reconciliationCaseId ?? null) === (input.caseId ?? null);
    if (!same) throw new RefundError("IDEMPOTENCY_CONFLICT");
    const refundedCents = await sumRecordedRefundCents(tx, payment.id);
    return { outcome: "duplicate", refundId: existing.id, summary: { paymentCents, refundedCents, remainingCents: remainingRefundableCents(paymentCents, refundedCents), status: payment.status } };
  }

  // Only Paymob (an online, externally refunded payment) accepts a record. COD cash is not refunded through a provider.
  if (payment.provider !== "PAYMOB") throw new RefundError("INELIGIBLE_PAYMENT");

  if (input.providerRefundReference) {
    const duplicate = await tx.paymentRefundRecord.findUnique({ where: { provider_providerRefundReference: { provider: payment.provider, providerRefundReference: input.providerRefundReference } }, select: { id: true } });
    if (duplicate) throw new RefundError("DUPLICATE_REFERENCE");
  }

  const refundedBefore = await sumRecordedRefundCents(tx, payment.id);
  const evaluation = evaluateRefund({ paymentStatus: payment.status, paymentCurrency: payment.currency, paymentCents, refundedCents: refundedBefore, amountCents, currency: input.currency });

  // No record yet: the id must be an operation THIS server opened for THIS payment and that is still open. A browser cannot
  // mint one, and an operation of another payment is not usable here.
  const operation = await tx.paymentRefundOperation.findUnique({ where: { id: input.operationId }, select: { id: true, paymentId: true, consumedAt: true } });
  if (!operation || operation.paymentId !== payment.id || operation.consumedAt) throw new RefundError("OPERATION_NOT_OPEN");

  let caseStatusBefore: string | undefined;
  if (input.caseId) {
    const [caseRow] = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "PaymentReconciliationCase" WHERE "id" = ${input.caseId}::uuid FOR UPDATE`;
    const reconciliationCase = caseRow ? await tx.paymentReconciliationCase.findUnique({ where: { id: input.caseId }, select: { id: true, status: true, paymentId: true } }) : null;
    // The case must already be tied to THIS payment (by exact id match or by an audited manual link) and still be open.
    if (!reconciliationCase || reconciliationCase.paymentId !== payment.id || (reconciliationCase.status !== "OPEN" && reconciliationCase.status !== "UNDER_REVIEW")) throw new RefundError("CASE_NOT_ELIGIBLE");
    caseStatusBefore = reconciliationCase.status;
  }

  let record: { id: string };
  try {
    record = await tx.paymentRefundRecord.create({
      data: {
        paymentId: payment.id,
        provider: payment.provider,
        amount: centsToMoney(amountCents),
        currency: payment.currency.toUpperCase(),
        providerRefundReference: input.providerRefundReference ?? null,
        externalRefundedAt: input.externalRefundedAt ?? null,
        reason: input.reason,
        idempotencyKey: input.operationId,
        recordedById: actorId,
        reconciliationCaseId: input.caseId ?? null,
      },
      select: { id: true },
    });
  } catch (error) {
    if (isUniqueViolation(error, "idempotencyKey")) throw new RefundError("IDEMPOTENCY_CONFLICT");
    if (isUniqueViolation(error, "providerRefundReference")) throw new RefundError("DUPLICATE_REFERENCE");
    throw error;
  }

  // Consume the operation in the same transaction: from here on this identity belongs to exactly one record.
  const consumed = await tx.paymentRefundOperation.updateMany({ where: { id: operation.id, consumedAt: null }, data: { consumedAt: new Date() } });
  if (consumed.count !== 1) throw new RefundError("OPERATION_NOT_OPEN");

  const statusChanged = evaluation.nextStatus !== payment.status;
  if (statusChanged) {
    const updated = await tx.payment.updateMany({ where: { id: payment.id, status: payment.status }, data: { status: evaluation.nextStatus } });
    if (updated.count !== 1) throw new RefundError("INELIGIBLE_PAYMENT");
  }

  if (input.caseId && caseStatusBefore === "OPEN") {
    await tx.paymentReconciliationCase.update({ where: { id: input.caseId }, data: { status: "UNDER_REVIEW", reviewedById: actorId, reviewedAt: new Date() } });
    await recordAdminAudit(tx, { actorId, action: "reconciliation.case_status_changed", resourceType: "PaymentReconciliationCase", resourceId: input.caseId, metadata: { from: "OPEN", to: "UNDER_REVIEW", trigger: "refund_recorded", refundId: record.id } });
  }

  await recordAdminAudit(tx, {
    actorId, action: "payment.refund_recorded", resourceType: "Payment", resourceId: payment.id,
    metadata: {
      refundId: record.id, orderId: payment.order.id, orderNumber: payment.order.orderNumber,
      amount: centsToMoney(amountCents), currency: payment.currency.toUpperCase(),
      refundedBeforeAmount: centsToMoney(refundedBefore), refundedAfterAmount: centsToMoney(evaluation.newTotalCents), remainingAmount: centsToMoney(evaluation.remainingAfterCents),
      providerRefundReference: input.providerRefundReference, externalRefundedAt: input.externalRefundedAt?.toISOString(),
      reason: input.reason, caseId: input.caseId, verifiedByAdmin: true,
    },
  });
  if (statusChanged) {
    await recordAdminAudit(tx, { actorId, action: "payment.status_changed_by_refund", resourceType: "Payment", resourceId: payment.id, metadata: { from: payment.status, to: evaluation.nextStatus, refundId: record.id, amount: centsToMoney(paymentCents), currency: payment.currency.toUpperCase() } });
  }

  // Phase 7: tell the customer a refund was RECORDED. Only here, only for a persisted PaymentRefundRecord that an administrator
  // verified at the provider; the amount is the record's own. A provider `REFUND_REPORTED` event never reaches this point, and
  // a retry of an already-recorded operation returned above as "duplicate" without notifying. Recording a refund still never
  // cancels the order or restores stock (unchanged); only this notification is added.
  await notifyRefundRecorded(tx, { id: record.id, amount: centsToMoney(amountCents), currency: payment.currency.toUpperCase() }, payment.order, evaluation.nextStatus === "REFUNDED");

  return { outcome: "recorded", refundId: record.id, summary: { paymentCents, refundedCents: evaluation.newTotalCents, remainingCents: evaluation.remainingAfterCents, status: evaluation.nextStatus } };
}
