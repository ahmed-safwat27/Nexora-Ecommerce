import type { PaymentProvider as ProviderName, PaymentStatus } from "@/lib/generated/prisma/enums";
export type PaymentIntent = {
  orderId: string;
  orderNumber: string;
  amount: string;
  currency: string;
  idempotencyKey: string;
  customer?: { firstName: string; lastName: string; email: string; phone: string; address: string; city: string; country: string; postalCode: string };
  items?: Array<{ name: string; description: string; amount: string; quantity: number }>;
};
export type PaymentResult = { provider: ProviderName; status: PaymentStatus; providerPaymentId: string | null; redirectUrl?: string };
/**
 * What a provider returns once, and only once, a callback has been authenticated. Every field must come from data the
 * provider authenticated: an unsigned field (for example a merchant reference echoed back by the provider) is never part
 * of this event, because whoever delivers the request can change it without breaking the signature. `amountCents` and
 * `currency` are the provider's own report of what was transacted, so the event processor can compare them with the
 * server-persisted payment instead of trusting that a signed callback is for the amount Nexora asked for.
 */
export type AuthenticatedProviderEvent = { providerEventId: string; providerPaymentId: string; status: ProviderEventStatus; amountCents: number; currency: string };
/**
 * What an authenticated provider event can say. `REFUND_REPORTED` means "the provider says this payment has been (at
 * least partly) refunded outside Nexora" and nothing more: it is deliberately NOT a PaymentStatus, because whether the
 * refund was full or partial is not something the adapter could establish from authenticated data. An adapter may emit
 * `REFUNDED` or `PARTIALLY_REFUNDED` only when the amount behind that claim is independently trusted.
 */
export type ProviderEventStatus = PaymentStatus | "REFUND_REPORTED";
export interface PaymentProvider {
  readonly name: ProviderName;
  createPayment(intent: PaymentIntent): Promise<PaymentResult>;
  verifyPayment(providerPaymentId: string): Promise<PaymentResult>;
  handleWebhook(payload: Uint8Array, signature: string | null): Promise<AuthenticatedProviderEvent>;
  refundPayment(providerPaymentId: string, amount: string): Promise<PaymentResult>;
}
