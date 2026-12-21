export type ReturnParams = Record<string, string | string[] | undefined>;
export type ReturnReference =
  | { kind: "none" }
  | { kind: "invalid" }
  | { kind: "order-number"; orderNumber: string }
  | { kind: "provider-order"; providerOrderId: string };

const ORDER_NUMBER = /^NX-[A-F0-9]{12}$/;
const PROVIDER_ORDER_ID = /^\d{1,18}$/;

/**
 * Reads which order the customer is coming back for. Paymob's documented response redirect carries `order`, its own
 * numeric order id (the `intention_order_id` Nexora stored as `providerPaymentId`); `merchant_order_id` (Nexora's
 * `NX-…` number) is also accepted. These values only choose WHICH of the signed-in customer's own orders to display:
 * they are never trusted as proof of anything and never change a payment or an order.
 */
export function parseReturnReference(params: ReturnParams): ReturnReference {
  const candidates = [params.merchant_order_id, params.order].filter((value) => value !== undefined);
  if (candidates.length === 0) return { kind: "none" };
  if (candidates.some((value) => typeof value !== "string")) return { kind: "invalid" };
  const values = candidates as string[];
  const orderNumber = values.find((value) => ORDER_NUMBER.test(value));
  if (orderNumber) return { kind: "order-number", orderNumber };
  const providerOrderId = values.find((value) => PROVIDER_ORDER_ID.test(value));
  return providerOrderId ? { kind: "provider-order", providerOrderId } : { kind: "invalid" };
}

