"use server";

import { revalidatePath } from "next/cache";
import { AdminAuthorizationError, getAdminActorId, withAdminTransaction } from "@/lib/admin/authz";
import { CaseError, closeCase, linkCaseToPayment, startCaseReview } from "@/lib/admin/reconciliation-admin";
import { reportServerError } from "@/lib/observability";
import { RefundError, type RefundErrorCode } from "@/lib/payments/recorded-refund-amounts";
import { openRefundOperation, recordVerifiedRefund } from "@/lib/payments/recorded-refunds";
import { closeReconciliationCaseSchema, linkReconciliationCaseSchema, openRefundOperationSchema, recordRefundSchema, startCaseReviewSchema } from "@/lib/validators";

/**
 * Server Actions of the Payment Reconciliation Center (Phase 6).
 *
 * Every action, in this order: (1) re-derives the administrator from the session AND the database role, before any input
 * is read; (2) validates every field with Zod (no client-supplied actor, role or permission exists in these schemas);
 * (3) runs the mutation in one transaction that re-checks the role again with a row lock and writes the audit event on
 * the same client. Failures return a curated message; no database or provider error text ever reaches the client.
 */
export type ReconciliationActionState = { success?: boolean; message?: string; fieldErrors?: Record<string, string[]> };

const DENIED: ReconciliationActionState = { success: false, message: "Administrator access is required." };
const INVALID: ReconciliationActionState = { success: false, message: "Please correct the highlighted fields." };

const REFUND_MESSAGES: Record<RefundErrorCode, string> = {
  INVALID_AMOUNT: "Enter an amount greater than zero with at most two decimals.",
  PAYMENT_NOT_FOUND: "Payment not found.",
  INELIGIBLE_PAYMENT: "This payment cannot accept a refund record in its current state.",
  CURRENCY_MISMATCH: "The refund currency does not match the payment currency.",
  OVER_REFUND: "The refund exceeds the amount still refundable for this payment.",
  IDEMPOTENCY_CONFLICT: "This request key was already used for a different refund.",
  OPERATION_NOT_OPEN: "This refund operation is not open any more. Reload the page and check the recorded refunds before trying again.",
  DUPLICATE_REFERENCE: "This provider refund reference is already recorded.",
  CASE_NOT_ELIGIBLE: "This case is not open for this payment.",
};

const CASE_MESSAGES: Record<CaseError["code"], string> = {
  CASE_NOT_FOUND: "Case not found.",
  CASE_STATE: "This case is no longer in a state that allows that change.",
  REFUND_REQUIRED: "Record a verified refund for this case before resolving it, or dismiss it after confirming that the provider dashboard shows no refund.",
  LINK_NOT_ALLOWED: "This payment cannot be linked to this case.",
  PAYMENT_NOT_FOUND: "Payment not found.",
};

function fieldErrors(error: { flatten(): { fieldErrors: Record<string, string[] | undefined> } }): Record<string, string[]> {
  const flat = error.flatten().fieldErrors;
  return Object.fromEntries(Object.entries(flat).flatMap(([key, value]) => (value && value.length > 0 ? [[key, value]] : [])));
}

function failure(error: unknown, operation: string, fallback: string): ReconciliationActionState {
  if (error instanceof AdminAuthorizationError) return DENIED;
  if (error instanceof RefundError) return { success: false, message: REFUND_MESSAGES[error.code] };
  if (error instanceof CaseError) return { success: false, message: CASE_MESSAGES[error.code] };
  reportServerError("admin.reconciliation_failed", { operation }, error);
  return { success: false, message: fallback };
}

function refresh(caseId?: string, paymentId?: string) {
  revalidatePath("/admin/payments"); revalidatePath("/admin/payments/reconciliation"); revalidatePath("/admin");
  if (caseId) revalidatePath(`/admin/payments/reconciliation/${caseId}`);
  if (paymentId) revalidatePath(`/admin/payments/${paymentId}`);
}

export async function startCaseReviewAction(_state: ReconciliationActionState, formData: FormData): Promise<ReconciliationActionState> {
  if (!(await getAdminActorId())) return DENIED;
  const parsed = startCaseReviewSchema.safeParse({ caseId: formData.get("caseId") });
  if (!parsed.success) return { ...INVALID, fieldErrors: fieldErrors(parsed.error) };
  try {
    await withAdminTransaction((tx, actorId) => startCaseReview(tx, actorId, parsed.data.caseId));
  } catch (error) { return failure(error, "start_review", "Unable to update the case."); }
  refresh(parsed.data.caseId);
  return { success: true, message: "Case moved to review." };
}

export async function closeReconciliationCaseAction(_state: ReconciliationActionState, formData: FormData): Promise<ReconciliationActionState> {
  if (!(await getAdminActorId())) return DENIED;
  const parsed = closeReconciliationCaseSchema.safeParse({
    caseId: formData.get("caseId"), outcome: formData.get("outcome"), note: formData.get("note"),
    confirmReviewed: formData.get("confirmReviewed"), confirmNoRefund: formData.get("confirmNoRefund"),
  });
  if (!parsed.success) return { ...INVALID, fieldErrors: fieldErrors(parsed.error) };
  try {
    await withAdminTransaction((tx, actorId) => closeCase(tx, actorId, parsed.data));
  } catch (error) { return failure(error, "close_case", "Unable to update the case."); }
  refresh(parsed.data.caseId);
  return { success: true, message: parsed.data.outcome === "RESOLVED" ? "Case resolved." : "Case dismissed." };
}

export async function linkReconciliationCaseAction(_state: ReconciliationActionState, formData: FormData): Promise<ReconciliationActionState> {
  if (!(await getAdminActorId())) return DENIED;
  const parsed = linkReconciliationCaseSchema.safeParse({
    caseId: formData.get("caseId"), paymentId: formData.get("paymentId"),
    explanation: formData.get("explanation"), confirmVerified: formData.get("confirmVerified"),
  });
  if (!parsed.success) return { ...INVALID, fieldErrors: fieldErrors(parsed.error) };
  try {
    await withAdminTransaction((tx, actorId) => linkCaseToPayment(tx, actorId, parsed.data));
  } catch (error) { return failure(error, "link_case", "Unable to update the case."); }
  refresh(parsed.data.caseId, parsed.data.paymentId);
  return { success: true, message: "Payment linked to the case." };
}

export async function recordRefundAction(_state: ReconciliationActionState, formData: FormData): Promise<ReconciliationActionState> {
  if (!(await getAdminActorId())) return DENIED;
  const parsed = recordRefundSchema.safeParse({
    paymentId: formData.get("paymentId"), caseId: formData.get("caseId"), amount: formData.get("amount"), currency: formData.get("currency"),
    reason: formData.get("reason"), providerRefundReference: formData.get("providerRefundReference"), externalRefundedAt: formData.get("externalRefundedAt"),
    confirmVerified: formData.get("confirmVerified"), operationId: formData.get("operationId"),
  });
  if (!parsed.success) return { ...INVALID, fieldErrors: fieldErrors(parsed.error) };
  try {
    const { confirmVerified: _confirmed, ...input } = parsed.data;
    void _confirmed;
    const result = await withAdminTransaction((tx, actorId) => recordVerifiedRefund(tx, actorId, input), { timeout: 15_000 });
    refresh(parsed.data.caseId, parsed.data.paymentId);
    return { success: true, message: result.outcome === "duplicate" ? "This refund was already recorded." : "Refund recorded." };
  } catch (error) { return failure(error, "record_refund", "Unable to record the refund."); }
}

/**
 * Open (or re-open: it is idempotent) the refund-recording operation of a payment. Authorizes from the database role first,
 * validates, then runs in one transaction that rechecks the role and locks the payment. Returns no identity to the caller:
 * the page reads the open operation from the database on its next render, so the browser never supplies or invents one.
 */
export async function openRefundOperationAction(_state: ReconciliationActionState, formData: FormData): Promise<ReconciliationActionState> {
  if (!(await getAdminActorId())) return DENIED;
  const parsed = openRefundOperationSchema.safeParse({ paymentId: formData.get("paymentId") });
  if (!parsed.success) return { ...INVALID, fieldErrors: fieldErrors(parsed.error) };
  try {
    await withAdminTransaction((tx, actorId) => openRefundOperation(tx, actorId, parsed.data.paymentId), { timeout: 15_000 });
    refresh(undefined, parsed.data.paymentId);
    // The case page shows the same refund form for its linked payment; its id is not known here, so refresh the whole pattern.
    revalidatePath("/admin/payments/reconciliation/[id]", "page");
    return { success: true, message: "Ready to record a refund." };
  } catch (error) { return failure(error, "open_refund_operation", "Unable to start a refund record."); }
}
