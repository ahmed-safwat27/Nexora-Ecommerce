// Phase 6.1 (finding C): what an authenticated Paymob refund report can and cannot distinguish. Real PostgreSQL.
//
// VERIFIED FROM PAYMOB'S PUBLISHED DOCUMENTATION (see docs/payment-reconciliation.md section 8):
//   - the processed-callback HMAC covers `id`, `is_refunded`, `has_parent_transaction`, `amount_cents`, `created_at`, `order.id`
//     and the other listed fields, and does NOT cover `refunded_amount_cents`, `parent_transaction` or `merchant_order_id`;
//   - `refunded_amount_cents` is described as the running total, and one payment can have several partial refund transactions.
// NOT VERIFIED (needs the Paymob sandbox): whether every partial refund sends its own callback, and with which flags.
//
// So the parent object's flag callback ("is_refunded": true, same `id`) carries NO signed field that differs between two partial
// refunds. It cannot be told apart from a redelivery, and Nexora must not invent an identity for it (that would mean trusting an
// unsigned field). A refund TRANSACTION of its own (has_parent_transaction: true) has its own signed `id`, so each one that
// arrives is a separate case. Either way an administrator can still record every independently verified refund.
//
// Nothing here is a real Paymob transaction: callbacks are signed with a TEST secret.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { bootPhase6, databaseUrl, sessionUser, type Phase6Context } from "../helpers/phase6-db";

describe("Phase 6.1 refund report identity (real database, signed test callbacks)", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, () => {
  let h: Phase6Context;
  let actions: typeof import("../../lib/actions/reconciliation.actions");
  let refunds: typeof import("../../lib/payments/recorded-refunds");
  let admin: string;

  before(async () => {
    h = await bootPhase6();
    [actions, refunds] = await Promise.all([import("../../lib/actions/reconciliation.actions"), import("../../lib/payments/recorded-refunds")]);
    admin = await h.makeUser("ADMIN");
  });
  after(async () => { await h.cleanup(); });

  const eventIds = async (paymentId: string) => (await h.prisma.paymentEvent.findMany({ where: { paymentId }, select: { providerEventId: true } })).map((e) => e.providerEventId).sort();
  const status = async (paymentId: string) => (await h.prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })).status;

  it("two partial-refund flag callbacks for the same transaction are indistinguishable from a redelivery: one event, one case, status untouched", async () => {
    const { payment, order } = await h.makeOrder({ status: "PAID", amount: "300.00" });
    const parentId = 9_100_000 + Math.floor(Math.random() * 100_000);
    // Same signed content both times; only the UNSIGNED running total differs, exactly as after a second partial refund.
    const first = h.transaction(order, payment, { id: parentId, is_refunded: true, refunded_amount_cents: 5_000 });
    const second = h.transaction(order, payment, { id: parentId, is_refunded: true, refunded_amount_cents: 12_500 });
    assert.equal((await h.deliver(first)).status, 200);
    assert.equal((await h.deliver(second)).status, 200);
    assert.deepEqual(await eventIds(payment.id), [`transaction:${parentId}:REFUND_REPORTED`], "no identity is derived from the unsigned refunded_amount_cents");
    const cases = await h.cases({ paymentId: payment.id });
    assert.equal(cases.length, 1);
    assert.equal(cases[0].reason, "REFUND_REPORTED");
    assert.equal(cases[0].signedAmount?.toFixed(2) ?? null, "300.00", "the only amount stored is the signed transaction amount, never the unsigned total");
    assert.equal(await status(payment.id), "PAID", "a refund report never changes the verified payment status");
    assert.equal(h.fetchCalls.length, 0);
  });

  it("refund transactions that carry their OWN signed id are separate cases, and a redelivery of one stays a single case", async () => {
    const { payment, order } = await h.makeOrder({ status: "PAID", amount: "300.00" });
    const childA = h.transaction(order, payment, { has_parent_transaction: true, parent_transaction: 111 });
    const childB = h.transaction(order, payment, { has_parent_transaction: true, parent_transaction: 111 });
    for (const child of [childA, childB, childA]) assert.equal((await h.deliver(child)).status, 200);
    const cases = await h.cases({ paymentId: payment.id });
    assert.equal(cases.length, 2, "two different signed transaction ids, two cases; the repeat of the first is not a third");
    assert.ok(cases.every((c) => c.reason === "CHILD_TRANSACTION" && c.status === "OPEN"));
    assert.equal(await status(payment.id), "PAID");
    assert.equal(await h.prisma.paymentEvent.count({ where: { paymentId: payment.id } }), 0, "a child transaction is not applied as a payment event");
  });

  it("the unsigned parent_transaction and merchant_order_id are never used to correlate or to build an identity", async () => {
    const { payment, order } = await h.makeOrder({ status: "PAID", amount: "300.00" });
    const other = await h.makeOrder({ status: "PAID", amount: "300.00" });
    const lying = h.transaction(order, payment, { has_parent_transaction: true, parent_transaction: 222, merchant_order_id: other.order.orderNumber });
    assert.equal((await h.deliver(lying)).status, 200);
    assert.equal((await h.cases({ paymentId: payment.id })).length, 1, "correlated by the authenticated order.id only");
    assert.equal((await h.cases({ paymentId: other.payment.id })).length, 0);
  });

  it("whatever the callbacks collapse to, an administrator can record EVERY independently verified refund on the payment", async () => {
    const { payment, order } = await h.makeOrder({ status: "PAID", amount: "300.00" });
    const parentId = 9_200_000 + Math.floor(Math.random() * 100_000);
    await h.deliver(h.transaction(order, payment, { id: parentId, is_refunded: true, refunded_amount_cents: 5_000 }));
    await h.deliver(h.transaction(order, payment, { id: parentId, is_refunded: true, refunded_amount_cents: 12_500 }));
    assert.equal((await h.cases({ paymentId: payment.id })).length, 1, "the two reports collapsed into one case");

    const form = (fields: Record<string, string>) => { const data = new FormData(); for (const [k, v] of Object.entries(fields)) data.set(k, v); return data; };
    const record = async (amount: string) => {
      await sessionUser.run(admin, () => actions.openRefundOperationAction({}, form({ paymentId: payment.id })));
      const operationId = (await refunds.getOpenRefundOperation(h.prisma, payment.id))!.id;
      return sessionUser.run(admin, () => actions.recordRefundAction({}, form({ paymentId: payment.id, amount, currency: "EGP", reason: "Verified in the Paymob dashboard, refund completed.", confirmVerified: "on", operationId })));
    };
    assert.equal((await record("50.00")).success, true);
    assert.equal((await record("75.00")).success, true);
    assert.deepEqual((await h.prisma.paymentRefundRecord.findMany({ where: { paymentId: payment.id }, orderBy: { createdAt: "asc" } })).map((r) => r.amount.toFixed(2)), ["50.00", "75.00"]);
    assert.equal(await status(payment.id), "PARTIALLY_REFUNDED");
  });
});
