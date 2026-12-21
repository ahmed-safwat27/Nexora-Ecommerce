import { moneyToCents } from "@/lib/commerce/money";
import { canTransitionPaymentStatus } from "@/lib/order-utils";

/**
 * Pure refund-recording rules (Phase 6). No database, no floating point: every amount is an integer number of cents
 * obtained through the existing `moneyToCents` helper from the string form of a Prisma Decimal.
 *
 * A refund in Nexora is a RECORD of a refund an administrator verified at the provider. Nexora never executes one.
 */
export const REFUND_ELIGIBLE_STATUSES = ["PAID", "PARTIALLY_REFUNDED"] as const;
export type RefundEligibleStatus = (typeof REFUND_ELIGIBLE_STATUSES)[number];
export type RefundOutcomeStatus = "PARTIALLY_REFUNDED" | "REFUNDED";

export type RefundErrorCode =
  | "INVALID_AMOUNT"
  | "PAYMENT_NOT_FOUND"
  | "INELIGIBLE_PAYMENT"
  | "CURRENCY_MISMATCH"
  | "OVER_REFUND"
  | "IDEMPOTENCY_CONFLICT"
  | "OPERATION_NOT_OPEN"
  | "DUPLICATE_REFERENCE"
  | "CASE_NOT_ELIGIBLE";

export class RefundError extends Error {
  constructor(readonly code: RefundErrorCode) {
    super(code);
    this.name = "RefundError";
  }
}

/** A positive amount with at most two decimals, as typed into the form. Throws INVALID_AMOUNT on anything else. */
export function parseRefundAmountCents(value: string): number {
  const text = value.trim();
  if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(text)) throw new RefundError("INVALID_AMOUNT");
  const cents = moneyToCents(text);
  if (cents <= 0) throw new RefundError("INVALID_AMOUNT");
  return cents;
}

export function remainingRefundableCents(paymentCents: number, refundedCents: number): number {
  return Math.max(0, paymentCents - refundedCents);
}

export type RefundEvaluationInput = {
  paymentStatus: string;
  paymentCurrency: string;
  paymentCents: number;
  /** Sum of the refund records already persisted for this payment. */
  refundedCents: number;
  amountCents: number;
  currency: string;
};

/**
 * Decides whether `amountCents` may be recorded now and what the payment status becomes. REFUNDED only when the
 * cumulative recorded amount equals the full payment amount; otherwise PARTIALLY_REFUNDED.
 */
export function evaluateRefund(input: RefundEvaluationInput): { newTotalCents: number; remainingAfterCents: number; nextStatus: RefundOutcomeStatus } {
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0) throw new RefundError("INVALID_AMOUNT");
  if (!(REFUND_ELIGIBLE_STATUSES as readonly string[]).includes(input.paymentStatus)) throw new RefundError("INELIGIBLE_PAYMENT");
  if (input.currency.toUpperCase() !== input.paymentCurrency.toUpperCase()) throw new RefundError("CURRENCY_MISMATCH");
  const newTotalCents = input.refundedCents + input.amountCents;
  if (newTotalCents > input.paymentCents) throw new RefundError("OVER_REFUND");
  const nextStatus: RefundOutcomeStatus = newTotalCents === input.paymentCents ? "REFUNDED" : "PARTIALLY_REFUNDED";
  // The same transition table the rest of Nexora uses: PAID -> (PARTIALLY_)REFUNDED, PARTIALLY_REFUNDED -> REFUNDED.
  if (!canTransitionPaymentStatus(input.paymentStatus as Parameters<typeof canTransitionPaymentStatus>[0], nextStatus)) throw new RefundError("INELIGIBLE_PAYMENT");
  return { newTotalCents, remainingAfterCents: input.paymentCents - newTotalCents, nextStatus };
}
