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
export interface PaymentProvider {
  readonly name: ProviderName;
  createPayment(intent: PaymentIntent): Promise<PaymentResult>;
  verifyPayment(providerPaymentId: string): Promise<PaymentResult>;
  handleWebhook(payload: Uint8Array, signature: string | null): Promise<{ providerEventId: string; providerPaymentId: string; orderReference?: string; status: PaymentStatus }>;
  refundPayment(providerPaymentId: string, amount: string): Promise<PaymentResult>;
}
