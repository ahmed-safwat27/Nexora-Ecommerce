// Phase 6.1 (finding D): an administrator-recorded refund racing a delayed or repeated PAID callback, on real PostgreSQL.
//
// The races are made DETERMINISTIC, not probabilistic. The "administrator" side is a real transaction that this test holds
// open: it does what the real code does (applies the collection, calls the real `recordVerifiedRefund`) and then waits at a
// gate. The callback side is the REAL webhook route handler, delivered with a real HMAC while the gate is closed. The test
// waits until the callback is either blocked on a database lock (PostgreSQL reports it in pg_stat_activity) or has
// finished, and only then releases the gate and commits. Whatever the interleaving was, the invariant is the same: the
// refund an administrator verified is never undone by a callback, and the refund ledger is exactly what was recorded.
//
// NOTHING HERE IS A REAL PAYMOB TRANSACTION. The callbacks are signed with a TEST secret, like the rest of the Phase 6 suite.
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { bootPhase6, databaseUrl, sessionUser, type Phase6Context } from "../helpers/phase6-db";

describe("Phase 6.1 refund recording vs Paymob callback ordering (real database)", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, () => {
  let h: Phase6Context;
  let refunds: typeof import("../../lib/payments/recorded-refunds");
  let admin: string;

  before(async () => {
    h = await bootPhase6();
    refunds = await import("../../lib/payments/recorded-refunds");
    admin = await h.makeUser("ADMIN");
  });
  after(async () => { await h.cleanup(); });

  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const lockWaiters = async () => Number((await h.prisma.$queryRaw<Array<{ n: bigint }>>`SELECT count(*)::bigint AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND pid <> pg_backend_pid()`)[0].n);

  /** Resolves once the promise has settled OR a backend is waiting on a lock (the callback is queued behind the admin's transaction). */
  async function waitUntilBlockedOrSettled(promise: Promise<unknown>): Promise<"blocked" | "settled"> {
    let settled = false;
    promise.then(() => { settled = true; }, () => { settled = true; });
    for (let i = 0; i < 200; i += 1) {
      if (settled) return "settled";
      if (await lockWaiters() > 0) return "blocked";
      await sleep(25);
    }
    throw new Error("the callback neither finished nor blocked within 5 seconds");
  }

  /**
   * Run `adminWork` inside an open transaction, deliver `callback` while that transaction is still open, wait until the
   * callback is blocked or finished, then let the transaction commit. Returns the callback's answer and how it interleaved.
   */
  async function raceCallbackAgainstOpenTransaction<T>(adminWork: (tx: Parameters<Parameters<Phase6Context["prisma"]["$transaction"]>[0]>[0]) => Promise<void>, callback: () => Promise<T>) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let entered!: () => void;
    const adminEntered = new Promise<void>((resolve) => { entered = resolve; });
    const adminTx = h.prisma.$transaction(async (tx) => { await adminWork(tx); entered(); await gate; }, { timeout: 30_000, maxWait: 10_000 });
    await adminEntered;
    const delivered = callback();
    const how = await waitUntilBlockedOrSettled(delivered);
    release();
    await adminTx;
    return { how, answer: await delivered };
  }

  /** The real two-step flow, inside the caller's transaction: open the operation, then record under its server-issued id. */
  const refundInTx = async (tx: Parameters<typeof refunds.recordVerifiedRefund>[0], paymentId: string, amount: string) => {
    const { operationId } = await refunds.openRefundOperation(tx, admin, paymentId);
    return refunds.recordVerifiedRefund(tx, admin, { paymentId, amount, currency: "EGP", reason: "Verified in the Paymob dashboard, refund completed.", operationId });
  };

  const ledger = async (paymentId: string) => (await h.prisma.paymentRefundRecord.findMany({ where: { paymentId }, orderBy: { createdAt: "asc" } })).map((r) => r.amount.toFixed(2));
  const status = async (paymentId: string) => (await h.prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })).status;

  it("a collection callback that read the payment BEFORE the refund was committed cannot overwrite the refunded status", async () => {
    // Payment still PENDING when the callback reads it; the administrator's transaction then (a) applies the collection and
    // (b) records a verified partial refund, and only then commits. The callback's own write must not undo (b).
    const { payment, order } = await h.makeOrder({ status: "PENDING", amount: "300.00", paidAt: null, orderStatus: "PENDING" });
    const { answer } = await raceCallbackAgainstOpenTransaction(async (tx) => {
      await tx.payment.update({ where: { id: payment.id }, data: { status: "PAID", paidAt: new Date() } });
      await refundInTx(tx, payment.id, "100.00");
    }, () => h.deliver(h.transaction(order, payment)));
    assert.equal(answer.status, 200);
    assert.equal(await status(payment.id), "PARTIALLY_REFUNDED", "the stale callback must not move the payment back to PAID");
    assert.deepEqual(await ledger(payment.id), ["100.00"], "the refund ledger is exactly what the administrator recorded");
    assert.equal(h.fetchCalls.length, 0, "nothing ever calls Paymob");
  });

  it("a repeated PAID callback (same Paymob transaction) racing the refund recording changes nothing", async () => {
    const { payment, order } = await h.makeOrder({ status: "PENDING", amount: "200.00", paidAt: null, orderStatus: "PENDING" });
    const original = h.transaction(order, payment);
    assert.equal((await h.deliver(original)).json.result, "processed");
    assert.equal(await status(payment.id), "PAID");
    const { answer } = await raceCallbackAgainstOpenTransaction((tx) => refundInTx(tx, payment.id, "50.00").then(() => undefined), () => h.deliver(original));
    assert.equal(answer.status, 200);
    assert.equal(await status(payment.id), "PARTIALLY_REFUNDED");
    assert.deepEqual(await ledger(payment.id), ["50.00"]);
    // A repeat of the SAME transaction is idempotent: still exactly one PAID event, no second case, nothing recollected.
    assert.equal(await h.prisma.paymentEvent.count({ where: { paymentId: payment.id, providerEventId: { startsWith: "transaction:" } } }), 1);
  });

  it("a delayed PAID callback for ANOTHER transaction racing the refund is held for review and never overwrites the refund", async () => {
    const { payment, order } = await h.makeOrder({ status: "PENDING", amount: "200.00", paidAt: null, orderStatus: "PENDING" });
    assert.equal((await h.deliver(h.transaction(order, payment))).json.result, "processed");
    const delayed = h.transaction(order, payment); // a different Paymob transaction id for the same Paymob order
    const { answer } = await raceCallbackAgainstOpenTransaction((tx) => refundInTx(tx, payment.id, "200.00").then(() => undefined), () => h.deliver(delayed));
    assert.equal(answer.status, 200);
    assert.equal(await status(payment.id), "REFUNDED", "a fully refunded payment stays REFUNDED");
    assert.deepEqual(await ledger(payment.id), ["200.00"]);
    const cases = await h.cases({ paymentId: payment.id });
    assert.ok(cases.length >= 1 && cases.every((c) => c.status === "OPEN"), "the stray collection is a case for a person, not a silent change");
    assert.equal((await h.prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status, "CONFIRMED", "recording a refund and receiving a callback never cancel the order");
  });

  it("the order of arrival does not matter: a callback delivered BEFORE the refund transaction starts and one delivered DURING it end in the same state", async () => {
    const before1 = await h.makeOrder({ status: "PAID", amount: "120.00" });
    const stray = h.transaction(before1.order, before1.payment);
    assert.equal((await h.deliver(stray)).status, 200); // second collection on a PAID payment: held for review
    await sessionUser.run(admin, () => h.prisma.$transaction((tx) => refundInTx(tx, before1.payment.id, "20.00")));
    const during = await h.makeOrder({ status: "PAID", amount: "120.00" });
    await raceCallbackAgainstOpenTransaction((tx) => refundInTx(tx, during.payment.id, "20.00").then(() => undefined), () => h.deliver(h.transaction(during.order, during.payment)));
    assert.equal(await status(before1.payment.id), await status(during.payment.id));
    assert.deepEqual(await ledger(before1.payment.id), await ledger(during.payment.id));
  });

  it("many callbacks and a refund fired in parallel always end with the refund intact and a single ledger row", async () => {
    for (let round = 0; round < 3; round += 1) {
      const { payment, order } = await h.makeOrder({ status: "PENDING", amount: "400.00", paidAt: null, orderStatus: "PENDING" });
      const callbacks = Array.from({ length: 5 }, () => h.deliver(h.transaction(order, payment)));
      const refund = (async () => { await sleep(5 * round); return h.prisma.$transaction((tx) => refundInTx(tx, payment.id, "40.00")).then(() => "recorded", (e: unknown) => (e as { code?: string }).code ?? String(e)); })();
      const [answers, refundOutcome] = await Promise.all([Promise.all(callbacks), refund]);
      assert.ok(answers.every((a) => a.status === 200));
      const ledgerRows = await ledger(payment.id);
      if (refundOutcome === "recorded") {
        assert.deepEqual(ledgerRows, ["40.00"]);
        assert.equal(await status(payment.id), "PARTIALLY_REFUNDED", "once recorded, a refund is never overwritten by a callback");
      } else {
        // The refund transaction ran before any callback had collected the payment: ineligible, nothing recorded.
        assert.deepEqual(ledgerRows, []);
        assert.equal(await status(payment.id), "PAID");
      }
    }
  });
});
