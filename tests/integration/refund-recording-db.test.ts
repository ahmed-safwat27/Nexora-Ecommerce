// Phase 6: verified external refund recording against a real PostgreSQL database.
// A refund here is a RECORD of one an administrator verified in the Paymob dashboard. NOTHING in this file is a real Paymob
// refund, and the harness fails any network call, so the tests also prove that no Paymob API request is ever made.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { bootPhase6, databaseUrl, sessionUser, type Phase6Context } from "../helpers/phase6-db";

describe("Phase 6 refund recording (real database)", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, () => {
  let h: Phase6Context;
  let actions: typeof import("../../lib/actions/reconciliation.actions");
  let authz: typeof import("../../lib/admin/authz");
  let refunds: typeof import("../../lib/payments/recorded-refunds");
  let admin: string;

  before(async () => {
    h = await bootPhase6();
    [actions, authz, refunds] = await Promise.all([import("../../lib/actions/reconciliation.actions"), import("../../lib/admin/authz"), import("../../lib/payments/recorded-refunds")]);
    admin = await h.makeUser("ADMIN");
  });
  after(async () => { await h.cleanup(); });

  const form = (fields: Record<string, string>) => { const data = new FormData(); for (const [k, v] of Object.entries(fields)) data.set(k, v); return data; };
  const asAdmin = <T>(fn: () => Promise<T>) => sessionUser.run(admin, fn);
  type Over = Record<string, string>;
  const refundForm = (paymentId: string, amount: string, over: Over = {}) => form({ paymentId, amount, currency: "EGP", reason: "Verified in the Paymob dashboard, refund completed.", confirmVerified: "on", operationId: randomUUID(), ...over });
  /** The real step an administrator takes first: open the refund operation, then read the id the SERVER issued. */
  const openOperation = async (paymentId: string) => {
    const opened = await sessionUser.run(admin, () => actions.openRefundOperationAction({}, form({ paymentId })));
    return opened.success ? (await refunds.getOpenRefundOperation(h.prisma, paymentId))?.id : undefined;
  };
  /** Record a refund the way the page does: under the payment's open operation (an unissued id when none can be opened). */
  const record = async (paymentId: string, amount: string, over: Over = {}, as: string | null = admin) => {
    const operationId = over.operationId ?? (await openOperation(paymentId)) ?? randomUUID();
    return sessionUser.run(as, () => actions.recordRefundAction({}, refundForm(paymentId, amount, { ...over, operationId })));
  };
  /** Like `record`, but a "this identical refund was already recorded" answer (another racer's operation) is retried as a new operation. */
  const recordNew = async (paymentId: string, amount: string, over: Over = {}) => {
    for (let attempt = 0; attempt < 15; attempt += 1) {
      const result = await record(paymentId, amount, over);
      if (result.message !== "This refund was already recorded.") return result;
    }
    throw new Error("could not obtain a fresh operation");
  };
  const payment = (id: string) => h.prisma.payment.findUniqueOrThrow({ where: { id } });
  const totalRecorded = async (id: string) => (await h.prisma.paymentRefundRecord.findMany({ where: { paymentId: id } })).reduce((sum, r) => sum + h.money.moneyToCents(r.amount.toFixed(2)), 0);
  const refundAudits = (id: string) => h.auditOf("Payment", id);

  /** A rejected request must leave no record, no audit event and an unchanged payment. */
  async function assertNothingChanged(id: string, before: string, records = 0) {
    assert.equal(JSON.stringify(await payment(id)), before);
    assert.equal(await h.prisma.paymentRefundRecord.count({ where: { paymentId: id } }), records);
    const refundAuditCount = (await refundAudits(id)).filter((a) => a.action === "payment.refund_recorded").length;
    assert.equal(refundAuditCount, records, "audit events match the persisted records exactly");
  }

  /* ============================== happy paths ============================== */

  it("a partial refund is recorded, sets PARTIALLY_REFUNDED and writes its audit events in the same transaction", async () => {
    const { payment: p, order } = await h.makeOrder({ status: "PAID", amount: "250.00" });
    const result = await record(p.id, "100.50", { providerRefundReference: `rf-${h.suffix}-1`, externalRefundedAt: "2026-12-10T09:30:00Z" });
    assert.deepEqual(result, { success: true, message: "Refund recorded." });
    assert.equal((await payment(p.id)).status, "PARTIALLY_REFUNDED");
    const [row] = await h.prisma.paymentRefundRecord.findMany({ where: { paymentId: p.id } });
    assert.equal(row.amount.toFixed(2), "100.50");
    assert.equal(row.currency, "EGP");
    assert.equal(row.recordedById, admin);
    assert.equal(row.provider, "PAYMOB");
    assert.equal(row.providerRefundReference, `rf-${h.suffix}-1`);
    assert.equal(row.externalRefundedAt?.toISOString(), "2026-12-10T09:30:00.000Z");
    assert.match(row.reason, /Verified in the Paymob dashboard/);
    const audits = await refundAudits(p.id);
    assert.deepEqual(audits.map((a) => a.action), ["payment.refund_recorded", "payment.status_changed_by_refund"]);
    assert.ok(audits.every((a) => a.actorId === admin));
    const meta = audits[0].metadata as Record<string, unknown>;
    assert.equal(meta.amount, "100.50");
    assert.equal(meta.remainingAmount, "149.50");
    assert.equal(meta.orderNumber, order.orderNumber);
    assert.deepEqual(audits[1].metadata, { from: "PAID", to: "PARTIALLY_REFUNDED", refundId: row.id, amount: "250.00", currency: "EGP" });
  });

  it("several partial refunds accumulate; the one that reaches the exact total flips the payment to REFUNDED", async () => {
    const { payment: p } = await h.makeOrder({ status: "PAID", amount: "100.00" });
    assert.equal((await record(p.id, "30.00")).success, true);
    assert.equal((await record(p.id, "30.00")).success, true);
    assert.equal((await payment(p.id)).status, "PARTIALLY_REFUNDED");
    assert.equal((await record(p.id, "39.99")).success, true);
    assert.equal((await payment(p.id)).status, "PARTIALLY_REFUNDED", "99.99 of 100.00 is still partial");
    assert.equal((await record(p.id, "0.02")).success, false, "one cent more than the remaining 0.01");
    assert.equal((await record(p.id, "0.01")).success, true);
    assert.equal((await payment(p.id)).status, "REFUNDED");
    assert.equal(await totalRecorded(p.id), 10000);
    assert.equal((await record(p.id, "0.01")).success, false, "nothing is refundable any more");
    assert.deepEqual((await refundAudits(p.id)).map((a) => a.action), ["payment.refund_recorded", "payment.status_changed_by_refund", "payment.refund_recorded", "payment.refund_recorded", "payment.refund_recorded", "payment.status_changed_by_refund"]);
  });

  it("a full refund in one operation sets REFUNDED", async () => {
    const { payment: p } = await h.makeOrder({ status: "PAID", amount: "1234.56" });
    assert.equal((await record(p.id, "1234.56")).success, true);
    assert.equal((await payment(p.id)).status, "REFUNDED");
    assert.equal(await totalRecorded(p.id), 123456);
  });

  it("integer money: amounts that float arithmetic gets wrong still add up exactly", async () => {
    const { payment: p } = await h.makeOrder({ status: "PAID", amount: "0.30" });
    assert.equal((await record(p.id, "0.10")).success, true);
    assert.equal((await record(p.id, "0.20")).success, true); // 0.1 + 0.2 !== 0.3 in floating point
    assert.equal((await payment(p.id)).status, "REFUNDED");
  });

  /* ============================== rejections leave nothing behind ============================== */

  it("rejects over-refund, currency mismatch and invalid or zero amounts without changing anything", async () => {
    const { payment: p } = await h.makeOrder({ status: "PAID", amount: "100.00" });
    const before = JSON.stringify(await payment(p.id));
    assert.match((await record(p.id, "100.01")).message ?? "", /exceeds the amount still refundable/);
    assert.match((await record(p.id, "50.00", { currency: "USD" })).message ?? "", /currency does not match/);
    for (const amount of ["0", "0.00", "-5", "1e3", "1,5", "12.345", "abc", " ", "", "NaN", "Infinity", "99999999999.00", "0x10"]) {
      const result = await record(p.id, amount);
      assert.equal(result.success, false, `amount ${JSON.stringify(amount)}`);
    }
    await assertNothingChanged(p.id, before);
  });

  it("rejects a payment that is not eligible: pending, failed, cancelled, authorized, fully refunded, COD, unknown", async () => {
    for (const status of ["PENDING", "AUTHORIZED", "FAILED", "CANCELLED", "REFUNDED"] as const) {
      const { payment: p } = await h.makeOrder({ status });
      const before = JSON.stringify(await payment(p.id));
      const result = await record(p.id, "10.00");
      assert.equal(result.success, false, status);
      assert.match(result.message ?? "", /cannot accept a refund record/);
      await assertNothingChanged(p.id, before);
    }
    const cod = await h.makeOrder({ status: "PAID", provider: "COD" });
    assert.equal((await record(cod.payment.id, "10.00")).success, false, "COD cash is not refunded through a provider record");
    assert.equal(await h.prisma.paymentRefundRecord.count({ where: { paymentId: cod.payment.id } }), 0);
    assert.match((await record(randomUUID(), "10.00")).message ?? "", /Payment not found/);
    assert.equal((await record("not-a-uuid", "10.00")).success, false);
  });

  it("requires the explicit verification confirmation, a reason and a valid operation id", async () => {
    const { payment: p } = await h.makeOrder({ status: "PAID" });
    const before = JSON.stringify(await payment(p.id));
    assert.equal((await record(p.id, "10.00", { confirmVerified: "" })).success, false);
    assert.equal((await record(p.id, "10.00", { confirmVerified: "off" })).success, false);
    assert.equal((await record(p.id, "10.00", { reason: "short" })).success, false);
    assert.equal((await record(p.id, "10.00", { reason: "   " })).success, false);
    assert.equal((await record(p.id, "10.00", { operationId: "abc" })).success, false);
    assert.equal((await record(p.id, "10.00", { operationId: "" })).success, false);
    assert.equal((await record(p.id, "10.00", { externalRefundedAt: "2999-01-01T00:00:00Z" })).success, false, "a refund cannot be dated in the future");
    assert.equal((await record(p.id, "10.00", { providerRefundReference: "bad ref; DROP" })).success, false);
    await assertNothingChanged(p.id, before);
  });

  /* ============================== idempotency ============================== */

  it("a client retry with the same operation records once and reports it; the same operation with different data is refused", async () => {
    const { payment: p } = await h.makeOrder({ status: "PAID", amount: "200.00" });
    const key = (await openOperation(p.id))!;
    assert.equal((await record(p.id, "50.00", { operationId: key })).message, "Refund recorded.");
    assert.equal((await record(p.id, "50.00", { operationId: key })).message, "This refund was already recorded.");
    assert.equal((await record(p.id, "50.00", { operationId: key })).success, true);
    assert.equal(await h.prisma.paymentRefundRecord.count({ where: { paymentId: p.id } }), 1);
    assert.equal(await totalRecorded(p.id), 5000);
    assert.equal((await refundAudits(p.id)).filter((a) => a.action === "payment.refund_recorded").length, 1);
    assert.match((await record(p.id, "60.00", { operationId: key })).message ?? "", /already used for a different refund/);
    const other = await h.makeOrder({ status: "PAID", amount: "200.00" });
    assert.match((await record(other.payment.id, "50.00", { operationId: key })).message ?? "", /already used for a different refund/);
    assert.equal(await h.prisma.paymentRefundRecord.count({ where: { paymentId: other.payment.id } }), 0);
  });

  it("a provider refund reference can be recorded only once, even against another payment", async () => {
    const a = await h.makeOrder({ status: "PAID", amount: "200.00" });
    const b = await h.makeOrder({ status: "PAID", amount: "200.00" });
    const reference = `rf-${h.suffix}-dup`;
    assert.equal((await record(a.payment.id, "10.00", { providerRefundReference: reference })).success, true);
    assert.match((await record(a.payment.id, "10.00", { providerRefundReference: reference })).message ?? "", /already recorded/);
    assert.match((await record(b.payment.id, "10.00", { providerRefundReference: reference })).message ?? "", /already recorded/);
    assert.equal(await h.prisma.paymentRefundRecord.count({ where: { paymentId: { in: [a.payment.id, b.payment.id] } } }), 1);
    // Refunds without a reference are not constrained against each other.
    assert.equal((await record(a.payment.id, "10.00")).success, true);
    assert.equal((await record(a.payment.id, "10.00")).success, true);
  });

  /* ============================== concurrency ============================== */

  it("concurrent requests competing for the remaining amount can never over-refund", async () => {
    const { payment: p } = await h.makeOrder({ status: "PAID", amount: "100.00" });
    const results = await Promise.all(Array.from({ length: 8 }, () => recordNew(p.id, "30.00")));
    assert.equal(results.filter((r) => r.success).length, 3, "only three 30.00 refunds fit in 100.00");
    assert.equal(await totalRecorded(p.id), 9000);
    assert.equal((await payment(p.id)).status, "PARTIALLY_REFUNDED");
    assert.ok(results.filter((r) => !r.success).every((r) => /exceeds the amount still refundable/.test(r.message ?? "")));

    const exact = await h.makeOrder({ status: "PAID", amount: "100.00" });
    const racing = await Promise.all([recordNew(exact.payment.id, "60.00"), recordNew(exact.payment.id, "60.00"), recordNew(exact.payment.id, "40.00"), recordNew(exact.payment.id, "40.00")]);
    const total = await totalRecorded(exact.payment.id);
    assert.ok(total <= 10000, "never more than the payment amount");
    assert.equal(racing.filter((r) => r.success).length, await h.prisma.paymentRefundRecord.count({ where: { paymentId: exact.payment.id } }), "every success is exactly one record");
    assert.equal((await payment(exact.payment.id)).status, total === 10000 ? "REFUNDED" : "PARTIALLY_REFUNDED", "the status always matches the ledger");
  });

  it("concurrent retries of one operation record exactly once", async () => {
    const { payment: p } = await h.makeOrder({ status: "PAID", amount: "100.00" });
    const key = (await openOperation(p.id))!;
    const results = await Promise.all(Array.from({ length: 8 }, () => record(p.id, "25.00", { operationId: key })));
    assert.ok(results.every((r) => r.success));
    assert.equal(results.filter((r) => r.message === "Refund recorded.").length, 1);
    assert.equal(await totalRecorded(p.id), 2500);
    assert.equal((await refundAudits(p.id)).filter((a) => a.action === "payment.refund_recorded").length, 1);
  });

  /* ============================== atomicity ============================== */

  it("a failing audit insert leaves no refund record, no status change and no audit event", async () => {
    const { payment: p } = await h.makeOrder({ status: "PAID", amount: "100.00" });
    const before = JSON.stringify(await payment(p.id));
    let calls = 0;
    const failingAudit = (tx: object, failOn: number) => new Proxy(tx, { get(target, key) { if (key === "adminAuditEvent") return { create: async (args: never) => { if (++calls === failOn) throw new Error("audit store down"); return (target as never as { adminAuditEvent: { create(a: unknown): Promise<unknown> } }).adminAuditEvent.create(args); } }; const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value; } }) as never;
    for (const failOn of [1, 2]) {
      calls = 0;
      await asAdmin(() => assert.rejects(authz.withAdminTransaction(async (tx, actorId) => refunds.recordVerifiedRefund(failingAudit(tx, failOn), actorId, { paymentId: p.id, amount: "40.00", currency: "EGP", reason: "Verified in the dashboard.", operationId: (await refunds.openRefundOperation(tx, actorId, p.id)).operationId })), /audit store down/));
      await assertNothingChanged(p.id, before);
    }
  });

  it("a record that fails after insert rolls back too (database rule violation)", async () => {
    const { payment: p } = await h.makeOrder({ status: "PAID", amount: "100.00" });
    const before = JSON.stringify(await payment(p.id));
    await assert.rejects(h.prisma.paymentRefundRecord.create({ data: { paymentId: p.id, provider: "PAYMOB", amount: "0.00", currency: "EGP", reason: "x", idempotencyKey: randomUUID(), recordedById: admin } }), /check/i);
    await assert.rejects(h.prisma.paymentRefundRecord.create({ data: { paymentId: p.id, provider: "PAYMOB", amount: "5.00", currency: "egp", reason: "x", idempotencyKey: randomUUID(), recordedById: admin } }), /check/i);
    await assert.rejects(h.prisma.paymentRefundRecord.create({ data: { paymentId: p.id, provider: "PAYMOB", amount: "5.00", currency: "EGP", reason: "   ", idempotencyKey: randomUUID(), recordedById: admin } }), /check/i);
    await assert.rejects(h.prisma.paymentRefundRecord.create({ data: { paymentId: p.id, provider: "PAYMOB", amount: "5.00", currency: "EGP", reason: "ok", providerRefundReference: " ", idempotencyKey: randomUUID(), recordedById: admin } }), /check/i);
    await assertNothingChanged(p.id, before);
  });

  /* ============================== recording a refund is only a record ============================== */

  it("never changes the order, inventory, coupon, cart or other notifications, and never calls Paymob", async () => {
    const { payment: p, order, userId } = await h.makeOrder({ status: "PAID", amount: "300.00" });
    const category = await h.prisma.category.create({ data: { name: `P6 ${h.suffix}`, slug: `p6-${h.suffix}`, status: "ACTIVE" } });
    h.created.categories.push(category.id);
    const product = await h.prisma.product.create({ data: { name: `P6 ${h.suffix}`, slug: `p6-prod-${h.suffix}`, description: "d", shortDescription: "d", brand: "Nexora", price: "100.00", categoryId: category.id, status: "ACTIVE" } });
    h.created.products.push(product.id);
    const variant = await h.prisma.productVariant.create({ data: { productId: product.id, sku: `P6-${h.suffix}`, name: "Default", price: "100.00", stock: 7, status: "ACTIVE", isDefault: true } });
    h.created.variants.push(variant.id);
    const coupon = await h.prisma.coupon.create({ data: { code: `P6${h.suffix}`.toUpperCase(), type: "PERCENTAGE", value: "10.00", usedCount: 3, usageLimit: 10, isActive: true } });
    h.created.coupons.push(coupon.id);
    await h.prisma.order.update({ where: { id: order.id }, data: { couponCode: coupon.code } });
    await h.prisma.orderItem.create({ data: { orderId: order.id, productId: product.id, categoryId: category.id, categoryName: category.name, variantId: variant.id, sku: variant.sku, productName: product.name, variantName: "Default", slug: product.slug, image: "/x.jpg", unitPrice: "100.00", quantity: 3, lineTotal: "300.00" } });
    const snapshot = async () => JSON.stringify({
      order: await h.prisma.order.findUniqueOrThrow({ where: { id: order.id }, include: { items: true } }),
      stock: (await h.prisma.productVariant.findUniqueOrThrow({ where: { id: variant.id } })).stock,
      ledger: await h.prisma.inventoryTransaction.count({ where: { variantId: variant.id } }),
      coupon: (await h.prisma.coupon.findUniqueOrThrow({ where: { id: coupon.id } })).usedCount,
      carts: await h.prisma.cart.count({ where: { userId } }),
      // Phase 7: recording a verified refund legitimately creates one customer REFUND_RECORDED notification per persisted
      // refund record (asserted separately below). Every OTHER notification must still be exactly as before.
      notificationsExceptRefundRecorded: await h.prisma.notification.count({ where: { orderId: order.id, type: { not: "REFUND_RECORDED" } } }),
      paymentEvents: await h.prisma.paymentEvent.count({ where: { paymentId: p.id } }),
    });
    const before = await snapshot();
    assert.equal((await record(p.id, "100.00")).success, true);
    assert.equal((await record(p.id, "200.00")).success, true);
    assert.equal((await payment(p.id)).status, "REFUNDED");
    assert.equal(await snapshot(), before, "order, stock, ledger, coupon usage, cart and non-refund notifications are exactly as before");
    const refundNotifications = await h.prisma.notification.findMany({ where: { orderId: order.id, type: "REFUND_RECORDED" } });
    assert.equal(refundNotifications.length, 2, "exactly one customer notification per persisted refund record");
    assert.ok(refundNotifications.every((n) => n.userId === userId && n.audience === "CUSTOMER"), "addressed only to the order's customer");
    assert.deepEqual(h.fetchCalls, [], "no network request was made");
  });

  it("a delayed or duplicate PAID callback can never revert a refunded payment to PAID", async () => {
    for (const refunded of [["100.00"], ["40.00"], ["100.00", "150.00"]]) {
      const { order, payment: p } = await h.makeOrder({ status: "PAID", amount: "250.00" });
      const original = h.transaction(order, p);
      for (const amount of refunded) assert.equal((await record(p.id, amount)).success, true);
      const status = (await payment(p.id)).status;
      assert.ok(status === "REFUNDED" || status === "PARTIALLY_REFUNDED");
      const ledger = await totalRecorded(p.id);
      const late = await h.deliver(original);
      assert.equal(late.status, 200);
      assert.equal((await payment(p.id)).status, status, "still refunded");
      assert.equal(await totalRecorded(p.id), ledger);
      assert.equal((await h.prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status, "CONFIRMED");
      const cases = await h.cases({ paymentId: p.id });
      assert.ok(cases.every((c) => ["SECOND_COLLECTION", "TRANSITION_NOT_ALLOWED"].includes(c.reason)), "a late PAID is held for review, not applied");
    }
  });

  it("a REFUND_REPORTED callback records no refund amount and moves no totals", async () => {
    const { order, payment: p } = await h.makeOrder({ status: "PAID", amount: "250.00" });
    assert.equal((await record(p.id, "50.00")).success, true);
    const report = h.transaction(order, p, { is_refunded: true, refunded_amount_cents: 25_000 });
    await h.deliver(report);
    assert.equal(await totalRecorded(p.id), 5000, "only the administrator-verified record counts");
    assert.equal((await payment(p.id)).status, "PARTIALLY_REFUNDED");
    assert.equal((await h.cases({ paymentId: p.id, reason: "REFUND_REPORTED" })).length, 1);
  });

  it("recording a refund from a case links it, moves OPEN to UNDER_REVIEW and lets the case be resolved; it needs an eligible case of THIS payment", async () => {
    const { order, payment: p } = await h.makeOrder({ status: "PAID", amount: "250.00" });
    await h.deliver(h.transaction(order, p, { is_refunded: true }));
    const [row] = await h.cases({ paymentId: p.id });
    const other = await h.makeOrder({ status: "PAID", amount: "250.00" });
    assert.match((await record(other.payment.id, "10.00", { caseId: row.id })).message ?? "", /not open for this payment/);
    assert.equal(await h.prisma.paymentRefundRecord.count({ where: { paymentId: other.payment.id } }), 0);

    assert.equal((await record(p.id, "250.00", { caseId: row.id })).success, true);
    const reviewed = await h.prisma.paymentReconciliationCase.findUniqueOrThrow({ where: { id: row.id } });
    assert.equal(reviewed.status, "UNDER_REVIEW");
    assert.equal(reviewed.reviewedById, admin);
    assert.equal((await h.prisma.paymentRefundRecord.findFirstOrThrow({ where: { paymentId: p.id } })).reconciliationCaseId, row.id);
    const resolved = await asAdmin(() => actions.closeReconciliationCaseAction({}, form({ caseId: row.id, outcome: "RESOLVED", note: "Refund verified in the dashboard and recorded.", confirmReviewed: "on" })));
    assert.equal(resolved.success, true);
    assert.equal((await h.auditOf("PaymentReconciliationCase", row.id)).map((a) => a.action).join(), "reconciliation.case_status_changed,reconciliation.case_resolved");
    assert.match((await record(p.id, "1.00", { caseId: row.id })).message ?? "", /cannot accept|not open/, "a closed case accepts nothing more");
  });

  /* ============================== authorization ============================== */

  it("denies anonymous visitors and ordinary customers, and mutates nothing", async () => {
    const { payment: p, order } = await h.makeOrder({ status: "PAID" });
    const customer = await h.makeUser("USER");
    const before = JSON.stringify(await payment(p.id));
    for (const who of [null, customer, randomUUID()]) {
      const result = await record(p.id, "10.00", {}, who);
      assert.deepEqual(result, { success: false, message: "Administrator access is required." });
    }
    await h.deliver(h.transaction(order, p, { is_refunded: true }));
    const [row] = await h.cases({ paymentId: p.id });
    for (const who of [null, customer]) {
      const run = <T>(fn: () => Promise<T>) => sessionUser.run(who, fn);
      assert.equal((await run(() => actions.startCaseReviewAction({}, form({ caseId: row.id })))).success, false);
      assert.equal((await run(() => actions.closeReconciliationCaseAction({}, form({ caseId: row.id, outcome: "DISMISSED", note: "I am not an admin at all.", confirmReviewed: "on", confirmNoRefund: "on" })))).success, false);
      assert.equal((await run(() => actions.linkReconciliationCaseAction({}, form({ caseId: row.id, paymentId: p.id, explanation: "I am not an admin at all.", confirmVerified: "on" })))).success, false);
    }
    assert.equal(JSON.stringify(await payment(p.id)), before);
    assert.equal((await h.prisma.paymentReconciliationCase.findUniqueOrThrow({ where: { id: row.id } })).status, "OPEN");
    assert.equal(await h.prisma.paymentRefundRecord.count({ where: { paymentId: p.id } }), 0);
    assert.equal(await h.prisma.adminAuditEvent.count({ where: { actorId: customer } }), 0);
  });

  it("a client-supplied actor, user id or role is ignored: the record carries the server-derived administrator", async () => {
    const { payment: p } = await h.makeOrder({ status: "PAID" });
    const other = await h.makeUser("ADMIN");
    const result = await record(p.id, "10.00", { actorId: other, recordedById: other, userId: other, role: "ADMIN", actor: other });
    assert.equal(result.success, true);
    const [row] = await h.prisma.paymentRefundRecord.findMany({ where: { paymentId: p.id } });
    assert.equal(row.recordedById, admin);
    assert.ok((await refundAudits(p.id)).every((a) => a.actorId === admin));
  });

  it("a demoted administrator is refused even though their session still says ADMIN", async () => {
    const demoted = await h.makeUser("ADMIN");
    const { payment: p } = await h.makeOrder({ status: "PAID" });
    assert.equal((await record(p.id, "10.00", {}, demoted)).success, true, "still an admin");
    await h.prisma.user.update({ where: { id: demoted }, data: { role: "USER" } });
    const before = JSON.stringify(await payment(p.id));
    const refused = await record(p.id, "10.00", {}, demoted);
    assert.deepEqual(refused, { success: false, message: "Administrator access is required." });
    assert.equal(JSON.stringify(await payment(p.id)), before);
    assert.equal(await h.prisma.paymentRefundRecord.count({ where: { paymentId: p.id } }), 1);
  });

  it("the administrator role is re-checked INSIDE the transaction: a demotion after the first check blocks the mutation", async () => {
    const victim = await h.makeUser("ADMIN");
    const { payment: p } = await h.makeOrder({ status: "PAID" });
    // The caller passed getAdminActorId(), then was demoted before the transaction took its lock.
    await h.prisma.user.update({ where: { id: victim }, data: { role: "USER" } });
    await assert.rejects(h.prisma.$transaction(async (tx) => { await authz.assertAdminInTransaction(tx, victim); }), authz.AdminAuthorizationError);
    await assert.rejects(h.prisma.$transaction(async (tx) => { await authz.assertAdminInTransaction(tx, "not-a-uuid"); }), authz.AdminAuthorizationError);
    await assert.rejects(h.prisma.$transaction(async (tx) => { await authz.assertAdminInTransaction(tx, randomUUID()); }), authz.AdminAuthorizationError);
    assert.equal(await h.prisma.paymentRefundRecord.count({ where: { paymentId: p.id } }), 0);
  });

  it("the in-transaction check takes a shared row lock, so a concurrent demotion waits for the mutation to finish", async () => {
    const boss = await h.makeUser("ADMIN");
    let demotedAt = 0;
    let committedAt = 0;
    let demotion: Promise<unknown> = Promise.resolve();
    await h.prisma.$transaction(async (tx) => {
      await authz.assertAdminInTransaction(tx, boss);
      demotion = h.prisma.user.update({ where: { id: boss }, data: { role: "USER" } }).then(() => { demotedAt = Date.now(); });
      await new Promise((resolve) => setTimeout(resolve, 400));
      assert.equal(demotedAt, 0, "the demotion cannot commit while the admin-checked transaction is open");
      committedAt = Date.now();
    });
    await demotion;
    assert.ok(demotedAt >= committedAt);
    assert.equal((await h.prisma.user.findUniqueOrThrow({ where: { id: boss } })).role, "USER");
  });

  /* ============================== guards in the source ============================== */

  it("no code path updates or deletes a refund record, calls a provider refund API, or touches inventory/orders from refund code", () => {
    const root = path.resolve(__dirname, "../..");
    const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
    const files = ["lib/payments/recorded-refunds.ts", "lib/payments/recorded-refund-amounts.ts", "lib/actions/reconciliation.actions.ts", "lib/admin/reconciliation-admin.ts", "lib/payments/reconciliation.ts"];
    for (const file of files) {
      // Comments explain the rules in words that would trip the patterns, so only code is scanned.
      const source = read(file).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      assert.doesNotMatch(source, /paymentRefundRecord\.(update|updateMany|upsert|delete|deleteMany)\b/, `${file} must keep refund records append-only`);
      assert.doesNotMatch(source, /\bfetch\(|https?:\/\/|paymob\.com|accept\.paymob|PAYMOB_SECRET_KEY|PAYMOB_HMAC_SECRET/i, `${file} must never call or configure a provider`);
      assert.doesNotMatch(source, /inventoryTransaction|productVariant|coupon\.|\btx\.order\.(update|updateMany)|\btx\.cart\b/, `${file} must not touch inventory, coupons, orders or carts`);
    }
    // The payment provider interface has no refund operation either.
    assert.doesNotMatch(read("lib/payments/types.ts"), /createRefund|executeRefund|initiateRefund/i);
  });
});
