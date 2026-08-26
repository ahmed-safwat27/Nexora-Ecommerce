import type { PaymentIntent, PaymentProvider, PaymentResult } from "@/lib/payments/types";
import { buildPaymobIntention, mapPaymobStatus, nestedValue, parsePaymobTransaction, verifyPaymobHmac } from "@/lib/payments/providers/paymob-utils";

type Config = { baseUrl: string; secretKey: string; publicKey: string; hmacSecret: string; integrationId: number; fetcher?: typeof fetch };
export function validatePaymobConfig(config: Config) {
  if (!/^https:\/\//.test(config.baseUrl) || !config.secretKey || !config.publicKey || !config.hmacSecret || !Number.isInteger(config.integrationId) || config.integrationId <= 0) throw new Error("Paymob configuration is incomplete.");
  return config;
}
type IntentionResponse = { id?: string; intention_order_id?: string | number; client_secret?: string };
export class PaymobProvider implements PaymentProvider {
  readonly name = "PAYMOB" as const;
  private readonly fetcher: typeof fetch;
  constructor(private readonly config: Config) { validatePaymobConfig(config); this.fetcher = config.fetcher ?? fetch; }
  async createPayment(intent: PaymentIntent): Promise<PaymentResult> {
    const response = await this.fetcher(`${this.config.baseUrl.replace(/\/$/, "")}/v1/intention/`, {
      method: "POST", headers: { Authorization: `Token ${this.config.secretKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(buildPaymobIntention(intent, this.config.integrationId)),
    });
    if (!response.ok) throw new Error(`Paymob intention creation failed (${response.status}).`);
    const data = await response.json() as IntentionResponse;
    if (!data.client_secret || (!data.intention_order_id && !data.id)) throw new Error("Paymob returned an incomplete payment intention.");
    const providerPaymentId = String(data.intention_order_id ?? data.id);
    const checkout = `${this.config.baseUrl.replace(/\/$/, "")}/unifiedcheckout/?publicKey=${encodeURIComponent(this.config.publicKey)}&clientSecret=${encodeURIComponent(data.client_secret)}`;
    return { provider: "PAYMOB", status: "PENDING", providerPaymentId, redirectUrl: checkout };
  }
  async verifyPayment(): Promise<PaymentResult> { throw new Error("Paymob payment status is confirmed through authenticated callbacks."); }
  async handleWebhook(payload: Uint8Array, signature: string | null) {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(payload));
    const obj = parsePaymobTransaction(nestedValue(parsed, "obj") ?? parsed);
    if (!verifyPaymobHmac(obj, signature, this.config.hmacSecret)) throw new Error("Invalid Paymob callback signature.");
    const providerPaymentId = nestedValue(obj, "order.id");
    const transactionId = nestedValue(obj, "id");
    if (!providerPaymentId || !transactionId) throw new Error("Paymob callback is missing transaction correlation.");
    const status = mapPaymobStatus(obj);
    const reference = nestedValue(obj, "order.merchant_order_id") ?? nestedValue(obj, "special_reference") ?? nestedValue(obj, "extras.nexora_order_number");
    return { providerEventId: `transaction:${transactionId}:${status}`, providerPaymentId: String(providerPaymentId), orderReference: typeof reference === "string" && /^NX-[A-F0-9]{12}$/.test(reference) ? reference : undefined, status };
  }
  async refundPayment(): Promise<PaymentResult> { throw new Error("Paymob refunds are not enabled for this merchant configuration."); }
}
