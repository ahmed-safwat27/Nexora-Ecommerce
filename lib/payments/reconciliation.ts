import type { PaymentProvider, PaymentStatus, ReconciliationReason } from "@/lib/generated/prisma/enums";
import type { Prisma } from "@/lib/generated/prisma/client";
import { centsToMoney } from "@/lib/commerce/money";
import { notifyReconciliationCase } from "@/lib/notifications/events";

/**
 * Durable persistence of payment reconciliation cases (Phase 6).
 *
 * Phase 5.1 reports every authenticated provider event that it deliberately did NOT apply as an error-level
 * `commerce.payment.reconciliation_required` log line. A log line is not a work queue, so the same events are now also
 * written here, in the same transaction as the processing when there is one.
 *
 * Trust rules (all inherited from Phase 5.1, none relaxed):
 *  - Only an event that has ALREADY passed HMAC verification may reach this module. The callers are the webhook route
 *    after `handleWebhook` succeeded and `processVerifiedPaymentEvent`; an unauthenticated request never gets here.
 *  - Only authenticated identifiers are stored. No raw body, no unsigned field (so no `merchant_order_id`, no
 *    `refunded_amount_cents`), no secret, no customer data.
 *  - A payment is linked ONLY by the exact authenticated provider payment id (already resolved by the caller), never by a
 *    reference. An unmatched event stays unlinked until a person links it (lib/admin/reconciliation-admin.ts).
 *  - `signedAmount` is the SIGNED transaction `amount_cents` of the callback. It is not, and is never read as, a refund
 *    amount.
 *
 * Idempotency: `dedupeKey` (`<provider>:<reason>:<providerEventId>`) is unique and the insert is ON CONFLICT DO NOTHING,
 * so redelivered and concurrent callbacks open exactly one case and never abort the surrounding transaction.
 */

/** The reasons exactly as the Phase 5.1 code names them in its log lines. */
export const RECONCILIATION_REASON_CODES = [
  "unknown_payment", "refund_reported", "integration_mismatch", "child_transaction", "transition_not_allowed",
  "already_collected", "second_collection", "second_collection_race", "amount_mismatch", "currency_mismatch",
] as const;
export type ReconciliationReasonCode = (typeof RECONCILIATION_REASON_CODES)[number];

export function reasonCodeToEnum(code: ReconciliationReasonCode): ReconciliationReason {
  return code.toUpperCase() as ReconciliationReason;
}

/** Only the two delegates this module touches, so it accepts either the root client or a transaction client. */
export type ReconciliationClient = Pick<Prisma.TransactionClient, "paymentReconciliationCase" | "payment" | "notification" | "user" | "notificationPreference">;

/**
 * A redelivery of the same callback can only re-emit the administrator notification of a case this recent. Redeliveries
 * happen within hours; a much older open case whose notification was already read and purged must not reappear.
 */
const NOTIFICATION_REDELIVERY_WINDOW_MS = 24 * 60 * 60 * 1000;

export type ReconciliationCaseInput = {
  provider: PaymentProvider;
  reason: ReconciliationReasonCode;
  eventType: string;
  /** ProviderEventStatus of the authenticated event, when it was mapped. */
  eventStatus?: string | null;
  providerPaymentId?: string | null;
  providerEventId: string;
  /** Pass the payment when (and only when) the caller matched it by the authenticated provider payment id. */
  payment?: { id: string; status: PaymentStatus } | null;
  /** The signed transaction amount in cents, never a refund amount. */
  signedAmountCents?: number | null;
  currency?: string | null;
  /**
   * For callbacks that were rejected before a payment lookup (a child transaction): resolve the payment by the exact
   * authenticated provider payment id so the case shows its context. Never used for an integration mismatch.
   */
  linkByAuthenticatedProviderPaymentId?: boolean;
};

/** Printable ASCII only, bounded: an authenticated identifier is stored, but never trusted to be well-shaped. */
export function safeIdentifier(value: unknown, max = 128): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).replace(/[^\x20-\x7E]/g, "").trim().slice(0, max);
  return text.length > 0 ? text : null;
}

export function caseDedupeKey(provider: PaymentProvider, reason: ReconciliationReasonCode, providerEventId: string): string {
  return `${provider}:${reason}:${providerEventId}`;
}

/**
 * Records one case. Returns `created: false` when an identical case already exists (a redelivery). Throws on a database
 * failure so a caller inside a transaction rolls back and a webhook answers 500 (the provider then redelivers) instead of
 * losing the case.
 */
export async function recordReconciliationCase(db: ReconciliationClient, input: ReconciliationCaseInput): Promise<{ created: boolean }> {
  const providerEventId = safeIdentifier(input.providerEventId);
  if (!providerEventId) throw new Error("A reconciliation case needs an authenticated provider event id.");
  const providerPaymentId = safeIdentifier(input.providerPaymentId);

  let payment = input.payment ?? null;
  if (!payment && input.linkByAuthenticatedProviderPaymentId && providerPaymentId) {
    payment = await db.payment.findFirst({ where: { provider: input.provider, providerPaymentId }, select: { id: true, status: true } });
  }

  const currency = typeof input.currency === "string" && /^[A-Z]{3}$/.test(input.currency) ? input.currency : null;
  const hasAmount = currency !== null && typeof input.signedAmountCents === "number" && Number.isSafeInteger(input.signedAmountCents) && input.signedAmountCents >= 0;

  const result = await db.paymentReconciliationCase.createMany({
    data: [{
      dedupeKey: caseDedupeKey(input.provider, input.reason, providerEventId),
      provider: input.provider,
      reason: reasonCodeToEnum(input.reason),
      eventType: safeIdentifier(input.eventType, 64) ?? "UNKNOWN",
      eventStatus: safeIdentifier(input.eventStatus, 32),
      providerPaymentId,
      providerEventId,
      paymentId: payment?.id ?? null,
      paymentStatusAtCapture: payment?.status ?? null,
      signedAmount: hasAmount ? centsToMoney(input.signedAmountCents as number) : null,
      currency: hasAmount ? currency : null,
    }],
    skipDuplicates: true,
  });

  // Phase 7: an open case needs a person, so every administrator is notified (idempotently: one row per administrator per case,
  // UNIQUE userId + dedupeKey). This also runs when the case already existed, because a previous attempt may have created the
  // case and then failed before its notification was written (the webhook then answered 5xx and the provider redelivered);
  // the insert is a no-op if the notifications are already there. Carries only the reason code and the order number.
  const opened = await db.paymentReconciliationCase.findUnique({ where: { dedupeKey: caseDedupeKey(input.provider, input.reason, providerEventId) }, select: { id: true, status: true, reason: true, createdAt: true } });
  if (opened && opened.status === "OPEN" && (result.count === 1 || Date.now() - opened.createdAt.getTime() < NOTIFICATION_REDELIVERY_WINDOW_MS)) {
    const order = payment ? await db.payment.findUnique({ where: { id: payment.id }, select: { order: { select: { orderNumber: true } } } }) : null;
    await notifyReconciliationCase(db, { id: opened.id, reason: opened.reason, orderNumber: order?.order.orderNumber ?? null });
  }
  return { created: result.count === 1 };
}
