import type { AuthenticatedProviderEvent, PaymentIntent, PaymentProvider, PaymentResult } from "@/lib/payments/types";
import { buildPaymobIntention, mapPaymobStatus, nestedValue, parsePaymobTransaction, PaymobCallbackIgnored, paymobCents, verifyPaymobHmac } from "@/lib/payments/providers/paymob-utils";

/** Upper bound for the one outbound Paymob call. Short enough to finish inside a serverless request, long enough for Paymob's normal latency. */
export const PAYMOB_REQUEST_TIMEOUT_MS = 10_000;
type Config = { baseUrl: string; secretKey: string; publicKey: string; hmacSecret: string; integrationId: number; fetcher?: typeof fetch; timeoutMs?: number };
export function validatePaymobConfig(config: Config) {
  if (!/^https:\/\//.test(config.baseUrl) || !config.secretKey || !config.publicKey || !config.hmacSecret || !Number.isInteger(config.integrationId) || config.integrationId <= 0) throw new Error("Paymob configuration is incomplete.");
  if (config.timeoutMs !== undefined && (!Number.isInteger(config.timeoutMs) || config.timeoutMs < 1 || config.timeoutMs > 60_000)) throw new Error("Paymob configuration is incomplete.");
  return config;
}
type IntentionResponse = { id?: string; intention_order_id?: string | number; client_secret?: string };
export class PaymobProvider implements PaymentProvider {
  readonly name = "PAYMOB" as const;
  private readonly fetcher: typeof fetch;
  constructor(private readonly config: Config) { validatePaymobConfig(config); this.fetcher = config.fetcher ?? fetch; }
  async createPayment(intent: PaymentIntent): Promise<PaymentResult> {
    const base = this.config.baseUrl.replace(/\/$/, "");
    let response: Response;
    try {
      response = await this.fetcher(`${base}/v1/intention/`, {
        method: "POST", headers: { Authorization: `Token ${this.config.secretKey}`, "Content-Type": "application/json" },
        body: JSON.stringify(buildPaymobIntention(intent, this.config.integrationId)),
        signal: AbortSignal.timeout(this.config.timeoutMs ?? PAYMOB_REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      // Never forward the underlying error: it can carry request details. A timeout and a network failure are both a failed attempt.
      throw new Error(error instanceof Error && error.name === "TimeoutError" ? "Paymob intention creation timed out." : "Paymob intention creation could not reach Paymob.");
    }
    if (!response.ok) throw new Error(`Paymob intention creation failed (${response.status}).`);
    let data: IntentionResponse;
    try { data = await response.json() as IntentionResponse; } catch { throw new Error("Paymob returned an unreadable payment intention."); }
    // `intention_order_id` is the Paymob order id that every later callback carries as `order.id`. The intention `id`
    // is a different identifier that a callback cannot be matched on, so it is never accepted as a substitute.
    const orderId = data.intention_order_id;
    if (typeof data.client_secret !== "string" || !data.client_secret || (typeof orderId !== "number" && typeof orderId !== "string") || !/^\d{1,20}$/.test(String(orderId))) throw new Error("Paymob returned an incomplete payment intention.");
    const checkout = `${base}/unifiedcheckout/?publicKey=${encodeURIComponent(this.config.publicKey)}&clientSecret=${encodeURIComponent(data.client_secret)}`;
    return { provider: "PAYMOB", status: "PENDING", providerPaymentId: String(orderId), redirectUrl: checkout };
  }
  async verifyPayment(): Promise<PaymentResult> { throw new Error("Paymob payment status is confirmed through authenticated callbacks."); }
  async handleWebhook(payload: Uint8Array, signature: string | null): Promise<AuthenticatedProviderEvent> {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(payload));
    // Paymob also posts other callback objects (for example saved-card TOKEN objects) to the same URL. They change
    // nothing in Nexora, so they are acknowledged without being authenticated or applied.
    const callbackType = nestedValue(parsed, "type");
    if (typeof callbackType === "string" && callbackType.toUpperCase() !== "TRANSACTION") throw new PaymobCallbackIgnored("unsupported_type");
    const obj = parsePaymobTransaction(nestedValue(parsed, "obj") ?? parsed);
    if (!verifyPaymobHmac(obj, signature, this.config.hmacSecret)) throw new Error("Invalid Paymob callback signature.");
    // From here on the callback is authenticated, and ONLY fields inside Paymob's HMAC are used. Paymob does not sign
    // `order.merchant_order_id`, `refunded_amount_cents` or the order-level amounts, so none is read below.
    const providerPaymentId = nestedValue(obj, "order.id");
    const transactionId = nestedValue(obj, "id");
    if (!providerPaymentId || !transactionId) throw new Error("Paymob callback is missing transaction correlation.");
    const ids = { providerPaymentId: String(providerPaymentId), transactionId: String(transactionId) };
    // A validly signed callback can still belong to another Paymob integration of the same account. Nexora only
    // creates intentions for its configured integration, so anything else is not Nexora's payment to change.
    const integrationId = nestedValue(obj, "integration_id");
    if (typeof integrationId !== "number" && typeof integrationId !== "string" || String(integrationId) !== String(this.config.integrationId)) {
      throw new PaymobCallbackIgnored("integration_mismatch", { ...ids, receivedIntegrationId: String(integrationId ?? ""), expectedIntegrationId: String(this.config.integrationId) });
    }
    // A refund, void or capture is a child of an earlier transaction: it is not a new collection and must not be read as one.
    if (nestedValue(obj, "has_parent_transaction") === true) throw new PaymobCallbackIgnored("child_transaction", ids);
    const amountCents = paymobCents(nestedValue(obj, "amount_cents"));
    const currency = nestedValue(obj, "currency");
    if (amountCents === undefined || typeof currency !== "string" || !currency.trim()) throw new Error("Paymob callback is missing its amount or currency.");
    const status = mapPaymobStatus(obj);
    return { providerEventId: `transaction:${transactionId}:${status}`, providerPaymentId: ids.providerPaymentId, status, amountCents, currency: currency.trim().toUpperCase() };
  }

  async refundPayment(): Promise<PaymentResult> { throw new Error("Paymob refunds are not enabled for this merchant configuration."); }
}
