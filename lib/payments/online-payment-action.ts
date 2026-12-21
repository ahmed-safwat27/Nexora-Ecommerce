/**
 * What the order page may offer for an online (Paymob) order. Pure and provider-neutral so it can be tested without a
 * page or a database. It only decides which control to show; it never changes a payment: the status shown always comes
 * from the persisted payment, which only an authenticated provider event can move to PAID.
 */
export type OnlinePaymentView = {
  /** "retry" starts a fresh attempt, "resume" returns to the existing hosted checkout, "none" offers nothing. */
  action: "none" | "retry" | "resume";
  /** True while an attempt exists that Paymob has not yet reported on. */
  awaitingConfirmation: boolean;
  /** The validated hosted-checkout address, present only for "resume". */
  resumeUrl?: string;
  /**
   * Present (true) only when the latest attempt was CANCELLED while the order is still pending. A payment is cancelled
   * only by a merchant-side action (a void in Paymob, or the admin cancelling the order, which cancels the order too), so
   * it is a deliberate decision by a person rather than a technical failure. Retrying is therefore NOT offered: the
   * customer is told to contact the store, and an admin decides (cancel the order, or arrange payment another way).
   */
  paymentCancelled?: true;
};

/** An initiation that claimed an attempt but never stored a result after this long did not finish (crash or platform kill). */
export const STALLED_INITIATION_MS = 5 * 60_000;

type PaymentLike = { status: string; checkoutUrl: string | null; providerPaymentId: string | null; initiationStartedAt: Date | null; createdAt: Date };

function httpsUrl(value: string | null): string | undefined {
  if (!value) return undefined;
  try { const url = new URL(value); return url.protocol === "https:" ? url.toString() : undefined; } catch { return undefined; }
}

export function onlinePaymentView(order: { status: string; paymentMethod: string }, payment: PaymentLike | undefined, now: Date = new Date()): OnlinePaymentView {
  if (order.paymentMethod !== "ONLINE" || order.status !== "PENDING" || !payment) return { action: "none", awaitingConfirmation: false };
  if (payment.status === "FAILED") return { action: "retry", awaitingConfirmation: false };
  if (payment.status === "CANCELLED") return { action: "none", awaitingConfirmation: false, paymentCancelled: true };
  if (payment.status !== "PENDING") return { action: "none", awaitingConfirmation: false };
  const resumeUrl = httpsUrl(payment.checkoutUrl);
  if (resumeUrl) return { action: "resume", awaitingConfirmation: true, resumeUrl };
  const started = payment.initiationStartedAt ?? payment.createdAt;
  const stalled = !payment.providerPaymentId && now.getTime() - started.getTime() > STALLED_INITIATION_MS;
  return { action: stalled ? "retry" : "none", awaitingConfirmation: !stalled };
}
