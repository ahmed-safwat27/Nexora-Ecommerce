import "server-only";
import { CashOnDeliveryProvider } from "@/lib/payments/providers/cod";
import { PaymobProvider } from "@/lib/payments/providers/paymob";
import type { PaymentProvider } from "@/lib/payments/types";
import { env } from "@/lib/env";
export function isPaymobEnabled() { return env.PAYMENT_PROVIDER === "PAYMOB"; }
export function getPaymentProvider(method: "COD" | "PAYMOB"): PaymentProvider {
  if (method === "COD") return new CashOnDeliveryProvider();
  if (method === "PAYMOB" && env.PAYMENT_PROVIDER === "PAYMOB") {
    return new PaymobProvider({ baseUrl: env.PAYMOB_BASE_URL, secretKey: env.PAYMOB_SECRET_KEY!, publicKey: env.PAYMOB_PUBLIC_KEY!, hmacSecret: env.PAYMOB_HMAC_SECRET!, integrationId: env.PAYMOB_INTEGRATION_ID! });
  }
  throw new Error("The selected payment provider is not configured.");
}
