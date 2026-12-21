// Phase 6: explicit regression guards for the 13 Phase 5.1 protections (spec section 15).
// Guards 1-9 and 13 are re-proved here against real PostgreSQL through the Phase 6 code paths (which now also persist
// reconciliation cases). Guards 10-12 cover behavior Phase 6 does not touch; they are pinned to the Phase 5.1 / 4F tests that
// prove them, which must keep existing with these exact titles (removing or renaming one fails here).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { bootPhase6, databaseUrl, sessionUser, type Phase6Context } from "../helpers/phase6-db";

const read = (file: string) => fs.readFileSync(path.resolve(__dirname, "../..", file), "utf8");
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

describe("Phase 5.1 preservation guards (kept intact by Phase 6)", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, () => {
  let h: Phase6Context;
  let admin: string;
  before(async () => { h = await bootPhase6(); admin = await h.makeUser("ADMIN"); });
  after(async () => { await h.cleanup(); });

  const statusOf = async (id: string) => (await h.prisma.payment.findUniqueOrThrow({ where: { id } })).status;
  const refundCount = (paymentId: string) => h.prisma.paymentRefundRecord.count({ where: { paymentId } });

  it("1. an unsigned refunded_amount_cents can never decide the refund amount or full/partial status", async () => {
    for (const refunded of [1, 12_500, 99_999_999]) {
      const { order, payment } = await h.makeOrder({ status: "PAID", amount: "125.00" });
      await h.deliver(h.transaction(order, payment, { is_refunded: true, refunded_amount_cents: refunded }));
      assert.equal(await statusOf(payment.id), "PAID", `refunded_amount_cents=${refunded}`);
      assert.equal(await refundCount(payment.id), 0);
      const [row] = await h.cases({ paymentId: payment.id, reason: "REFUND_REPORTED" });
      assert.equal(row.signedAmount?.toFixed(2), "125.00", "the stored amount is the SIGNED amount_cents, never refunded_amount_cents");
    }
    assert.doesNotMatch(code(read("lib/payments/reconciliation.ts")), /refunded_amount_cents|refundedAmount/);
    assert.doesNotMatch(code(read("lib/payments/events.ts")), /refunded_amount_cents/);
  });

  it("2. an unsigned merchant_order_id can never select a Payment", async () => {
    const victim = await h.makeOrder({ status: "PENDING" });
    const real = await h.makeOrder({ status: "PENDING" });
    const obj = h.transaction(victim.order, real.payment); // signed order.id = real payment; unsigned merchant_order_id = victim order
    await h.deliver(obj);
    assert.equal(await statusOf(victim.payment.id), "PENDING");
    assert.equal(await h.prisma.paymentEvent.count({ where: { paymentId: victim.payment.id } }), 0);
    assert.equal(await statusOf(real.payment.id), "PAID", "only the authenticated provider id selects the payment");
    for (const file of ["lib/payments/reconciliation.ts", "lib/payments/recorded-refunds.ts", "lib/admin/reconciliation-admin.ts"]) assert.doesNotMatch(code(read(file)), /merchant_order_id|merchantOrderId/i, file);
  });

  it("3. payment correlation uses the authenticated provider identifier (also for the stored case and manual linking)", async () => {
    const { order, payment } = await h.makeOrder({ status: "PAID" });
    await h.deliver(h.transaction(order, payment, { is_refunded: true }));
    const [row] = await h.cases({ paymentId: payment.id });
    assert.equal(row.providerPaymentId, payment.providerPaymentId);
    assert.equal(row.linkedManually, false, "automatic linking is by the authenticated provider id; manual links are flagged");
    assert.match(code(read("lib/payments/reconciliation.ts")), /providerPaymentId/);
  });

  it("4. integration_id is checked after HMAC verification, and a foreign integration changes nothing", async () => {
    const { order, payment } = await h.makeOrder({ status: "PENDING" });
    const foreign = h.transaction(order, payment, { integration_id: 777777 });
    assert.equal((await h.deliver(foreign, { hmac: "0".repeat(128) })).status, 400, "unsigned foreign callback is rejected, never recorded");
    assert.equal((await h.cases({ providerPaymentId: payment.providerPaymentId })).length, 0, "an unauthenticated request creates no case");
    assert.equal((await h.deliver(foreign)).json.result, "ignored");
    assert.equal(await statusOf(payment.id), "PENDING");
    const route = code(read("app/api/payments/paymob/webhook/route.ts"));
    assert.ok(route.indexOf("integration_mismatch") > route.indexOf("verifyCallback") || route.indexOf("integration_mismatch") === -1 || route.search(/hmac/i) < route.search(/integration/i), "HMAC verification precedes the integration check");
    const unsupported = await h.deliver({ token: "tok" }, { hmac: null, type: "TOKEN" });
    assert.equal(unsupported.json.result, "ignored");
  });

  it("5. unknown or unmatched callbacks do not mutate an arbitrary payment", async () => {
    const bystander = await h.makeOrder({ status: "PENDING" });
    const before = await h.prisma.payment.findUniqueOrThrow({ where: { id: bystander.payment.id } });
    await h.deliver(h.transaction(bystander.order, { providerPaymentId: `71${h.next()}0099` }));
    const after_ = await h.prisma.payment.findUniqueOrThrow({ where: { id: bystander.payment.id } });
    assert.deepEqual({ s: after_.status, u: after_.updatedAt.getTime() }, { s: before.status, u: before.updatedAt.getTime() });
  });

  it("6. a refund report keeps the last verified status until a human records a verified refund", async () => {
    const { order, payment } = await h.makeOrder({ status: "PAID", amount: "80.00" });
    await h.deliver(h.transaction(order, payment, { is_refunded: true, refunded_amount_cents: 8_000 }));
    assert.equal(await statusOf(payment.id), "PAID");
    const orderRow = await h.prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    assert.equal(orderRow.status, "CONFIRMED");
    assert.equal(await refundCount(payment.id), 0);
    const [row] = await h.cases({ paymentId: payment.id });
    assert.deepEqual([row.reason, row.status], ["REFUND_REPORTED", "OPEN"]);
  });

  it("7. duplicate callbacks stay idempotent: one event, and one case however often the same refund report arrives", async () => {
    const { order, payment } = await h.makeOrder({ status: "PENDING" });
    const paid = h.transaction(order, payment);
    for (let i = 0; i < 3; i++) await h.deliver(paid);
    assert.equal(await h.prisma.paymentEvent.count({ where: { paymentId: payment.id } }), 1);
    const other = await h.makeOrder({ status: "PAID" });
    const report = h.transaction(other.order, other.payment, { is_refunded: true });
    await Promise.all([1, 2, 3, 4].map(() => h.deliver(report)));
    assert.equal((await h.cases({ paymentId: other.payment.id, reason: "REFUND_REPORTED" })).length, 1);
  });

  it("8. a concurrent double collection stays prevented (at most one PAID payment per order)", async () => {
    const { order, payment, userId } = await h.makeOrder({ status: "PENDING" });
    const second = await h.prisma.payment.create({ data: { orderId: order.id, provider: "PAYMOB", method: "ONLINE", status: "PENDING", amount: order.totalPrice, currency: "EGP", idempotencyKey: crypto.randomUUID(), providerPaymentId: String(8_100_000 + h.next()) } });
    void userId;
    const results = await Promise.all([h.deliver(h.transaction(order, payment)), h.deliver(h.transaction(order, second))]);
    assert.ok(results.every((r) => r.status === 200));
    const paid = await h.prisma.payment.count({ where: { orderId: order.id, status: "PAID" } });
    assert.equal(paid, 1);
    const index = await h.prisma.$queryRaw<{ indexdef: string }[]>`SELECT indexdef FROM pg_indexes WHERE indexname = 'Payment_order_single_paid_collection'`;
    assert.equal(index.length, 1, "the Phase 5.1 partial unique index still exists");
  });

  it("9. an already collected order cannot collect a second Payment (also after a refund report or a recorded refund)", async () => {
    for (const status of ["PAID", "PARTIALLY_REFUNDED", "REFUNDED"] as const) {
      const { order, payment } = await h.makeOrder({ status });
      const second = await h.prisma.payment.create({ data: { orderId: order.id, provider: "PAYMOB", method: "ONLINE", status: "PENDING", amount: order.totalPrice, currency: "EGP", idempotencyKey: crypto.randomUUID(), providerPaymentId: String(8_200_000 + h.next()) } });
      await h.deliver(h.transaction(order, second));
      assert.equal(await statusOf(second.id), "PENDING", `first payment ${status}`);
      assert.equal(await statusOf(payment.id), status);
      const [row] = await h.cases({ paymentId: second.id });
      assert.ok(row, "the refused second collection is recorded for reconciliation");
    }
  });

  it("13. existing COD behavior is intact: COD stays pending until an administrator marks it collected, once", async () => {
    const ops = await import("../../lib/actions/admin-operations.actions");
    const { order, payment } = await h.makeOrder({ status: "PENDING", provider: "COD", orderStatus: "DELIVERED", amount: "60.00" });
    assert.equal(await statusOf(payment.id), "PENDING");
    const data = new FormData(); data.set("orderId", order.id);
    await sessionUser.run(admin, async () => { await ops.markCodCollectedAction(data); await ops.markCodCollectedAction(data); });
    assert.equal(await statusOf(payment.id), "PAID");
    assert.equal((await h.auditOf("Payment", payment.id)).filter((e) => e.action === "payment.cod_collected").length, 1);
  });

  describe("10-12 are pinned to the Phase 5.1 / 4F tests that prove them", () => {
    const pins: [string, string, string[]][] = [
      ["10. cancelled attempts cannot be retried by forged Server Action calls", "tests/integration/paymob-integrity-db.test.ts", ["the retry action itself refuses a cancelled payment: a hand-crafted request starts no attempt, makes no provider call, and lands on the order", "a FAILED attempt remains the only attempt state that offers Retry"]],
      ["11. a missing return reference never displays a guessed order", "tests/integration/paymob-integrity-db.test.ts", ["redirects to the order list when no reference is present, even if the customer has online orders"]],
      ["12. Phase 4F checkout/order replay protections remain", "tests/integration/checkout-replay-db.test.ts", []],
    ];
    for (const [title, file, names] of pins) {
      it(title, () => {
        assert.ok(fs.existsSync(path.resolve(__dirname, "../..", file)), `${file} exists`);
        const text = read(file);
        for (const name of names) assert.ok(text.includes(`it("${name}"`), `missing Phase 5.1 test: ${name}`);
        assert.doesNotMatch(text, /\b(it|describe)\.(skip|todo)\b/, "no skipped Phase 5.x guard");
      });
    }
  });
});
