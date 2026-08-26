import type { PaymentIntent, PaymentProvider, PaymentResult } from "@/lib/payments/types";
export class CashOnDeliveryProvider implements PaymentProvider {
  readonly name = "COD" as const;
  async createPayment(intent: PaymentIntent): Promise<PaymentResult> { void intent; return { provider: "COD", status: "PENDING", providerPaymentId: null }; }
  async verifyPayment(providerPaymentId: string): Promise<PaymentResult> { void providerPaymentId; return { provider: "COD", status: "PENDING", providerPaymentId: null }; }
  async handleWebhook(payload: Uint8Array, signature: string | null): Promise<never> { void payload; void signature; throw new Error("Cash on delivery does not accept webhooks."); }
  async refundPayment(providerPaymentId: string, amount: string): Promise<never> { void providerPaymentId; void amount; throw new Error("Cash on delivery refunds require an offline process."); }
}
