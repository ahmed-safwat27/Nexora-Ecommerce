import { createHmac, timingSafeEqual } from "node:crypto";
import { moneyToCents } from "@/lib/commerce/money";
import type { PaymentIntent, ProviderEventStatus } from "@/lib/payments/types";
import { z } from "@/lib/zod";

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

/**
 * A callback that must be acknowledged (HTTP 200, so Paymob does not keep retrying it) but must never change Nexora
 * state. `details` carries identifiers only (never a payload or customer data) so the route can report it:
 * - `unsupported_type`: a non-transaction callback type (for example a saved-card TOKEN object).
 * - `child_transaction`: an authenticated refund, void or capture of an earlier transaction. It is not a new collection,
 *   and Nexora cannot tell from authenticated data which of those it is, so it is reported for reconciliation instead.
 * - `integration_mismatch`: an authenticated callback for a Paymob integration that is not the configured one.
 */
export type PaymobIgnoreReason = "unsupported_type" | "child_transaction" | "integration_mismatch";
export class PaymobCallbackIgnored extends Error {
  constructor(readonly reason: PaymobIgnoreReason, readonly details: Readonly<Record<string, string>> = {}) {
    super(`Paymob callback ignored (${reason}).`);
    this.name = "PaymobCallbackIgnored";
  }
}

const INVISIBLE_MARKS = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\u061C\uFEFF]/g;
/**
 * Paymob `billing_data.country` expects the ISO 3166-1 alpha-2 code. The checkout country is free text, so only the
 * three spellings of Egypt that Nexora recognizes are mapped: "Egypt", "EG" (any case) and the Arabic "مصر", ignoring
 * surrounding or doubled whitespace and invisible direction marks. Every other value is passed through exactly as
 * stored, never guessed into Egypt. The stored address, the order snapshot and the customer-facing display are not
 * touched: this only shapes the outgoing Paymob payload.
 */
export function normalizePaymobCountry(country: string): string {
  const key = country.normalize("NFKC").replace(INVISIBLE_MARKS, "").trim().replace(/\s+/g, " ").toLowerCase();
  return key === "egypt" || key === "eg" || key === "مصر" ? "EG" : country;
}

/** A whole, non-negative cent amount from a JSON number or a numeric string; anything else is `undefined`. */
export function paymobCents(value: unknown): number | undefined {
  const candidate = typeof value === "string" && /^\d+$/.test(value.trim()) ? Number(value.trim()) : value;
  return typeof candidate === "number" && Number.isSafeInteger(candidate) && candidate >= 0 ? candidate : undefined;
}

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
/**
 * Maps an AUTHENTICATED transaction to what Nexora may conclude. Only fields inside Paymob's HMAC are read here
 * (`tests/paymob-callback-integrity.test.ts` enforces it). In particular `refunded_amount_cents` is NOT signed, so it is
 * never read: a callback can be altered to carry any refunded amount under a valid signature. `is_refunded` IS signed,
 * but it says only that some refund happened (Paymob documents partial refunds), so the result is REFUND_REPORTED, never
 * REFUNDED or PARTIALLY_REFUNDED, and the payment keeps its last verified state until a person reconciles it.
 */
export function mapPaymobStatus(payload: unknown): ProviderEventStatus {
  const obj = asRecord(payload);
  if (obj.is_refunded === true) return "REFUND_REPORTED";
  if (obj.is_voided === true) return "CANCELLED";
  // A successful authorization that has not been captured holds funds but has not collected them.
  if (obj.success === true && obj.pending !== true) return obj.is_auth === true && obj.is_capture !== true ? "AUTHORIZED" : "PAID";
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
      country: normalizePaymobCountry(intent.customer.country), postal_code: intent.customer.postalCode,
      apartment: "NA", building: "NA", floor: "NA", state: "NA",
    },
    special_reference: intent.orderNumber,
    extras: { nexora_order_id: intent.orderId, nexora_order_number: intent.orderNumber, idempotency_key: intent.idempotencyKey },
  };
}
