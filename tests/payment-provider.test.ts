import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CashOnDeliveryProvider } from "../lib/payments/providers/cod";
describe("cash on delivery provider", () => {
  it("creates an unpaid pending payment intent without provider credentials", async () => { const result = await new CashOnDeliveryProvider().createPayment({ orderId: "order", orderNumber: "NX-1", amount: "20.00", currency: "EGP", idempotencyKey: "key" }); assert.deepEqual(result, { provider: "COD", status: "PENDING", providerPaymentId: null }); });
  it("does not pretend COD supports webhooks or online refunds", async () => { const provider = new CashOnDeliveryProvider(); await assert.rejects(provider.handleWebhook(new Uint8Array(), null)); await assert.rejects(provider.refundPayment("offline", "1.00")); });
});
