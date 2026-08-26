import { createHmac, timingSafeEqual } from "node:crypto";
import { moneyToCents } from "@/lib/commerce/money";
import type { PaymentStatus } from "@/lib/generated/prisma/enums";
import type { PaymentIntent } from "@/lib/payments/types";
import { z } from "zod";

export const PAYMOB_HMAC_FIELDS = [
  "amount_cents", "created_at", "currency", "error_occured", "has_parent_transaction", "id",
  "integration_id", "is_3d_secure", "is_auth", "is_capture", "is_refunded", "is_standalone_payment",
  "is_voided", "order.id", "owner", "pending", "source_data.pan", "source_data.sub_type",
  "source_data.type", "success",
] as const;

type JsonRecord = Record<string, unknown>;
const paymobTransactionSchema = z.object({
  amount_cents: z.union([z.string(), z.number()]),
  created_at: z.union([z.string(), z.number()]),
  currency: z.string(),
  error_occured: z.boolean(),
  has_parent_transaction: z.boolean(),
  id: z.union([z.string(), z.number()]),
  integration_id: z.union([z.string(), z.number()]),
  is_3d_secure: z.boolean(),
  is_auth: z.boolean(),
  is_capture: z.boolean(),
  is_refunded: z.boolean(),
  is_standalone_payment: z.boolean(),
  is_voided: z.boolean(),
  owner: z.union([z.string(), z.number()]),
  pending: z.boolean(),
  success: z.boolean(),
  order: z.object({ id: z.union([z.string(), z.number()]) }).passthrough(),
  source_data: z.object({
    pan: z.union([z.string(), z.number(), z.null()]),
    sub_type: z.union([z.string(), z.null()]),
    type: z.union([z.string(), z.null()]),
  }).passthrough(),
}).passthrough();

export function parsePaymobTransaction(value: unknown): JsonRecord {
  return paymobTransactionSchema.parse(value);
}
const asRecord = (value: unknown): JsonRecord => typeof value === "object" && value !== null && !Array.isArray(value) ? value as JsonRecord : {};
export function nestedValue(payload: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((value, key) => asRecord(value)[key], payload);
}
export function canonicalPaymobHmac(payload: unknown): string {
  return PAYMOB_HMAC_FIELDS.map((field) => {
    const value = nestedValue(payload, field);
    return value === null || value === undefined ? "" : String(value);
  }).join("");
}
export function verifyPaymobHmac(payload: unknown, signature: string | null, secret: string): boolean {
  if (!signature || !/^[a-f\d]{128}$/i.test(signature)) return false;
  const expected = createHmac("sha512", secret).update(canonicalPaymobHmac(payload)).digest("hex");
  const actualBuffer = Buffer.from(signature.toLowerCase(), "hex");
  const expectedBuffer = Buffer.from(expected, "hex");
  return actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer);
}
export function mapPaymobStatus(payload: unknown): PaymentStatus {
  const obj = asRecord(payload);
  if (obj.is_refunded === true) return "REFUNDED";
  if (obj.is_voided === true) return "CANCELLED";
  if (obj.success === true && obj.pending !== true) return "PAID";
  if (obj.pending === true) return "PENDING";
  if (obj.success === false || obj.error_occured === true) return "FAILED";
  throw new Error("Unsupported Paymob transaction state.");
}
export function buildPaymobIntention(intent: PaymentIntent, integrationId: number) {
  if (intent.currency !== "EGP") throw new Error("Paymob payments require EGP.");
  if (!intent.customer) throw new Error("Paymob customer details are required.");
  const amount = moneyToCents(intent.amount);
  return {
    amount,
    currency: "EGP",
    payment_methods: [integrationId],
    items: (intent.items ?? []).map((item) => ({ name: item.name, description: item.description, amount: moneyToCents(item.amount), quantity: item.quantity })),
    billing_data: {
      first_name: intent.customer.firstName, last_name: intent.customer.lastName, email: intent.customer.email,
      phone_number: intent.customer.phone, street: intent.customer.address, city: intent.customer.city,
      country: /^(egypt|eg)$/i.test(intent.customer.country) ? "EG" : intent.customer.country, postal_code: intent.customer.postalCode,
      apartment: "NA", building: "NA", floor: "NA", state: "NA",
    },
    special_reference: intent.orderNumber,
    extras: { nexora_order_id: intent.orderId, nexora_order_number: intent.orderNumber, idempotency_key: intent.idempotencyKey },
  };
}
