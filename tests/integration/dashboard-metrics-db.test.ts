// Phase 6: dashboard financial metrics against a real PostgreSQL database.
// Each test owns one UTC day in the far future (2031) so rows from other suites can never fall inside its window.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { bootPhase6, databaseUrl, type Phase6Context } from "../helpers/phase6-db";

describe("Phase 6 dashboard financial metrics (real database)", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, () => {
  let h: Phase6Context;
  let metrics: typeof import("../../lib/admin/financial-metrics");
  let admin: string;

  before(async () => {
    h = await bootPhase6();
    metrics = await import("../../lib/admin/financial-metrics");
    admin = await h.makeUser("ADMIN");
  });
  after(async () => { await h.cleanup(); });

  const at = (day: number, time = "12:00:00.000") => new Date(`2031-01-${String(day).padStart(2, "0")}T${time}Z`);
  const window = (day: number) => ({ from: at(day, "00:00:00.000"), toExclusive: at(day + 1, "00:00:00.000") });
  const get = (day: number) => metrics.getFinancialMetrics(h.prisma, window(day));
  /** Records a verified refund row directly (the recording service itself is covered by refund-recording-db.test.ts). */
  const refund = (paymentId: string, amount: string, currency = "EGP") => h.prisma.paymentRefundRecord.create({
    data: { paymentId, provider: "PAYMOB", amount, currency, reason: "Verified in the Paymob dashboard", idempotencyKey: randomUUID(), recordedById: admin },
  });

  it("gross order value counts non-cancelled orders only and is not money received", async () => {
    const day = 1;
    await h.makeOrder({ status: "PENDING", provider: "COD", amount: "100.00", createdAt: at(day), orderStatus: "PENDING" });
    await h.makeOrder({ status: "PAID", amount: "300.00", createdAt: at(day), paidAt: at(day) });
    await h.makeOrder({ status: "CANCELLED", amount: "999.00", createdAt: at(day), orderStatus: "CANCELLED" });
    const m = await get(day);
    assert.equal(m.store.orderCount, 2);
    assert.equal(m.store.grossOrderCents, 40_000);
    assert.equal(m.store.collectedCents, 30_000, "only the PAID payment is collected; the COD order is not");
    assert.equal(m.store.averageOrderCents, 20_000);
  });

  it("collected includes PAID, PARTIALLY_REFUNDED and REFUNDED and excludes PENDING, AUTHORIZED, FAILED and CANCELLED", async () => {
    const day = 2;
    for (const status of ["PAID", "PARTIALLY_REFUNDED", "REFUNDED"] as const) await h.makeOrder({ status, amount: "100.00", createdAt: at(day), paidAt: at(day) });
    for (const status of ["PENDING", "AUTHORIZED", "FAILED", "CANCELLED"] as const) await h.makeOrder({ status, amount: "500.00", createdAt: at(day), paidAt: null });
    const m = await get(day);
    assert.equal(m.store.collectedCents, 30_000);
  });

  it("net collected subtracts recorded refunds: partial refund reduces it, a full refund nets that payment to zero", async () => {
    const day = 3;
    const partial = await h.makeOrder({ status: "PARTIALLY_REFUNDED", amount: "250.00", createdAt: at(day), paidAt: at(day) });
    const full = await h.makeOrder({ status: "REFUNDED", amount: "80.00", createdAt: at(day), paidAt: at(day) });
    await h.makeOrder({ status: "PAID", amount: "20.00", createdAt: at(day), paidAt: at(day) });
    await refund(partial.payment.id, "100.50");
    await refund(full.payment.id, "30.00");
    await refund(full.payment.id, "50.00");
    const m = await get(day);
    assert.equal(m.store.collectedCents, 35_000);
    assert.equal(m.store.recordedRefundCents, 18_050);
    assert.equal(m.store.netCollectedCents, 16_950, "250.00 - 100.50 + 80.00 - 80.00 + 20.00");
  });

  it("a REFUND_REPORTED callback or open reconciliation case is never subtracted", async () => {
    const day = 4;
    const { payment, order } = await h.makeOrder({ status: "PAID", amount: "120.00", createdAt: at(day), paidAt: at(day) });
    await h.deliver(h.transaction(order, payment, { is_refunded: true, refunded_amount_cents: 12_000 }));
    const m = await get(day);
    assert.equal(m.store.recordedRefundCents, 0);
    assert.equal(m.store.netCollectedCents, 12_000);
  });

  it("a refund is attributed to the day the payment was collected, not the day it was recorded", async () => {
    const day = 5;
    const { payment } = await h.makeOrder({ status: "PARTIALLY_REFUNDED", amount: "60.00", createdAt: at(day), paidAt: at(day) });
    await refund(payment.id, "10.00"); // recorded "now" (2026), long after the 2031 collection day
    assert.equal((await get(day)).store.netCollectedCents, 5_000);
    assert.equal((await get(day + 1)).store.recordedRefundCents, 0);
  });

  it("other currencies are never summed into the store currency and are listed separately", async () => {
    const day = 7;
    await h.makeOrder({ status: "PAID", amount: "100.00", createdAt: at(day), paidAt: at(day) });
    const usd = await h.makeOrder({ status: "PAID", amount: "40.00", currency: "USD", createdAt: at(day), paidAt: at(day) });
    await refund(usd.payment.id, "5.00", "USD");
    const m = await get(day);
    assert.equal(m.store.currency, "EGP");
    assert.equal(m.store.collectedCents, 10_000);
    assert.equal(m.store.grossOrderCents, 10_000);
    assert.equal(m.store.recordedRefundCents, 0, "a USD refund does not reduce EGP collected");
    assert.equal(m.otherCurrencies.length, 1);
    assert.deepEqual({ c: m.otherCurrencies[0].currency, collected: m.otherCurrencies[0].collectedCents, net: m.otherCurrencies[0].netCollectedCents }, { c: "USD", collected: 4_000, net: 3_500 });
  });

  it("pending COD is reported separately and moves to collected only when an administrator marks it collected", async () => {
    const day = 8;
    const cod = await h.makeOrder({ status: "PENDING", provider: "COD", amount: "75.00", createdAt: at(day), orderStatus: "DELIVERED" });
    let m = await get(day);
    assert.equal(m.store.pendingCodCents, 7_500);
    assert.equal(m.store.collectedCents, 0);
    await h.prisma.payment.update({ where: { id: cod.payment.id }, data: { status: "PAID", paidAt: at(day) } });
    m = await get(day);
    assert.equal(m.store.pendingCodCents, 0);
    assert.equal(m.store.collectedCents, 7_500);
  });

  it("date boundaries: the start is inclusive, the end is exclusive, and a payment 1 ms outside is excluded", async () => {
    const day = 10;
    const w = window(day);
    await h.makeOrder({ status: "PAID", amount: "10.00", createdAt: w.from, paidAt: w.from });
    await h.makeOrder({ status: "PAID", amount: "20.00", createdAt: at(day, "23:59:59.999"), paidAt: at(day, "23:59:59.999") });
    await h.makeOrder({ status: "PAID", amount: "400.00", createdAt: w.toExclusive, paidAt: w.toExclusive });
    await h.makeOrder({ status: "PAID", amount: "800.00", createdAt: new Date(w.from.getTime() - 1), paidAt: new Date(w.from.getTime() - 1) });
    const m = await get(day);
    assert.equal(m.store.collectedCents, 3_000);
    assert.equal(m.store.orderCount, 2);
  });

  it("the window has an upper bound: analyticsWindow ends at the start of the next UTC day", () => {
    const w = metrics.analyticsWindow(7, new Date("2031-01-15T23:30:00Z"));
    assert.equal(w.toExclusive.toISOString(), "2031-01-16T00:00:00.000Z");
    assert.equal(w.from.toISOString(), "2031-01-09T00:00:00.000Z");
    const today = metrics.analyticsWindow(1, new Date("2031-01-15T00:00:00Z"));
    assert.equal(today.from.toISOString(), "2031-01-15T00:00:00.000Z");
  });

  it("an empty window is all zeros and the average order value does not divide by zero", async () => {
    const m = await get(28);
    assert.deepEqual({ ...m.store }, { currency: "EGP", orderCount: 0, grossOrderCents: 0, collectedCents: 0, recordedRefundCents: 0, netCollectedCents: 0, pendingCodCents: 0, averageOrderCents: 0 });
    assert.deepEqual(m.otherCurrencies, []);
  });

  it("net collected never goes negative, even for corrupted data", () => {
    assert.equal(metrics.netCollectedCents(1_000, 2_500), 0);
    assert.equal(metrics.netCollectedCents(1_000, 400), 600);
    assert.equal(metrics.averageOrderCents(1_001, 2), 501);
  });

  it("counts open and under-review reconciliation cases, and not resolved or dismissed ones", async () => {
    const before = (await get(28)).openReconciliationCases;
    const { payment, order } = await h.makeOrder({ status: "PAID", amount: "50.00" });
    await h.deliver(h.transaction(order, payment, { is_refunded: true, refunded_amount_cents: 5_000 }));
    assert.equal((await get(28)).openReconciliationCases, before + 1);
    await h.prisma.paymentReconciliationCase.updateMany({ where: { paymentId: payment.id }, data: { status: "UNDER_REVIEW", reviewedById: admin, reviewedAt: new Date() } });
    assert.equal((await get(28)).openReconciliationCases, before + 1);
    await h.prisma.paymentReconciliationCase.updateMany({ where: { paymentId: payment.id }, data: { status: "DISMISSED", resolvedById: admin, resolvedAt: new Date(), resolutionNote: "Checked, nothing to record." } });
    assert.equal((await get(28)).openReconciliationCases, before);
  });

  it("makes no profit, margin or cost claim", () => {
    const source = fs.readFileSync(path.resolve(__dirname, "../../lib/admin/financial-metrics.ts"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    assert.doesNotMatch(source, /profit|margin|costPrice|unitCost|cogs/i);
  });
});
