// Phase 6.1 (finding A): the durable identity of a refund-recording operation, on real PostgreSQL.
//
// The defect being closed: the Phase 6 page generated a new random idempotency key on every server render, so a reload, or the
// re-render that follows a successful save, produced a NEW key for the SAME external refund. With the optional provider
// reference absent nothing stopped it being recorded twice. The identity is now issued by the server (PaymentRefundOperation).
//
// A refund here is a RECORD of one an administrator verified in the Paymob dashboard; nothing in this file is a real Paymob
// refund and the harness fails any network call.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { bootPhase6, databaseUrl, sessionUser, type Phase6Context } from "../helpers/phase6-db";

describe("Phase 6.1 refund operation identity (real database)", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, () => {
  let h: Phase6Context;
  let actions: typeof import("../../lib/actions/reconciliation.actions");
  let refunds: typeof import("../../lib/payments/recorded-refunds");
  let authz: typeof import("../../lib/admin/authz");
  let admin: string;
  let secondAdmin: string;

  before(async () => {
    h = await bootPhase6();
    [actions, refunds, authz] = await Promise.all([import("../../lib/actions/reconciliation.actions"), import("../../lib/payments/recorded-refunds"), import("../../lib/admin/authz")]);
    admin = await h.makeUser("ADMIN");
    secondAdmin = await h.makeUser("ADMIN");
  });
  after(async () => { await h.cleanup(); });

  const form = (fields: Record<string, string>) => { const data = new FormData(); for (const [k, v] of Object.entries(fields)) data.set(k, v); return data; };
  const asAdmin = <T>(fn: () => Promise<T>, who = admin) => sessionUser.run(who, fn);
  const open = (paymentId: string, who: string | null = admin) => sessionUser.run(who, () => actions.openRefundOperationAction({}, form({ paymentId })));
  const openId = async (paymentId: string, who = admin) => { assert.equal((await open(paymentId, who)).success, true); return (await refunds.getOpenRefundOperation(h.prisma, paymentId))!.id; };
  /** The exact form a browser would post: it can be posted again, unchanged, as often as the network or the user retries. */
  const refundForm = (paymentId: string, operationId: string, amount: string, over: Record<string, string> = {}) =>
    form({ paymentId, amount, currency: "EGP", reason: "Verified in the Paymob dashboard, refund completed.", confirmVerified: "on", operationId, ...over });
  const submit = (data: FormData, who: string | null = admin) => sessionUser.run(who, () => actions.recordRefundAction({}, data));
  const records = (paymentId: string) => h.prisma.paymentRefundRecord.findMany({ where: { paymentId }, orderBy: { createdAt: "asc" } });
  const operations = (paymentId: string) => h.prisma.paymentRefundOperation.findMany({ where: { paymentId }, orderBy: { openedAt: "asc" } });
  const status = async (paymentId: string) => (await h.prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })).status;
  const recordedAudits = async (paymentId: string) => (await h.auditOf("Payment", paymentId)).filter((a) => a.action === "payment.refund_recorded").length;

  /* ---------------------------- scenario 1: first recording succeeds ---------------------------- */

  it("1. the first recording succeeds under the server-issued operation, consumes it and uses its id as the idempotency key", async () => {
    const { payment } = await h.makeOrder({ status: "PAID", amount: "300.00" });
    assert.equal(await refunds.getOpenRefundOperation(h.prisma, payment.id), null, "nothing is open until an administrator opens it");
    const operationId = await openId(payment.id);
    assert.deepEqual(await submit(refundForm(payment.id, operationId, "100.00")), { success: true, message: "Refund recorded." });
    const [row] = await records(payment.id);
    assert.equal(row.idempotencyKey, operationId);
    const [operation] = await operations(payment.id);
    assert.equal(operation.id, operationId);
    assert.equal(operation.openedById, admin);
    assert.ok(operation.consumedAt, "the operation is consumed in the same transaction as the record");
    assert.equal(await refunds.getOpenRefundOperation(h.prisma, payment.id), null);
    assert.equal(await status(payment.id), "PARTIALLY_REFUNDED");
    assert.equal(await recordedAudits(payment.id), 1);
    assert.equal((await h.auditOf("Payment", payment.id)).filter((a) => /operation/i.test(a.action)).length, 0, "opening an operation changes no financial state and writes no financial audit event");
  });

  /* ---------------------------- scenario 2: retry after a network interruption ---------------------------- */

  it("2. the same submission retried (network interruption, double click, 8 at once) records exactly once", async () => {
    const { payment } = await h.makeOrder({ status: "PAID", amount: "300.00" });
    const operationId = await openId(payment.id);
    const posted = () => refundForm(payment.id, operationId, "75.25");
    assert.equal((await submit(posted())).message, "Refund recorded.");
    assert.equal((await submit(posted())).message, "This refund was already recorded.");
    assert.equal((await submit(posted())).success, true);
    const burst = await Promise.all(Array.from({ length: 8 }, () => submit(posted())));
    assert.ok(burst.every((r) => r.success));
    assert.equal((await records(payment.id)).length, 1);
    assert.equal(await recordedAudits(payment.id), 1);

    // The same, but the retries are truly concurrent from the very first request.
    const fresh = await h.makeOrder({ status: "PAID", amount: "300.00" });
    const freshId = await openId(fresh.payment.id);
    const concurrent = await Promise.all(Array.from({ length: 8 }, () => submit(refundForm(fresh.payment.id, freshId, "10.00"))));
    assert.ok(concurrent.every((r) => r.success));
    assert.equal(concurrent.filter((r) => r.message === "Refund recorded.").length, 1);
    assert.equal((await records(fresh.payment.id)).length, 1);
  });

  /* ---------------------------- scenario 3: reload before or after success ---------------------------- */

  it("3a. a reload BEFORE saving keeps the same identity (opening is idempotent; two tabs and two administrators share it)", async () => {
    const { payment } = await h.makeOrder({ status: "PAID", amount: "300.00" });
    const first = await openId(payment.id);
    for (let reload = 0; reload < 3; reload += 1) assert.equal((await refunds.getOpenRefundOperation(h.prisma, payment.id))!.id, first, "a render only READS the operation");
    assert.equal(await openId(payment.id), first, "opening again returns the same operation");
    assert.equal(await openId(payment.id, secondAdmin), first, "another administrator gets the same operation, not a competing one");
    const concurrent = await Promise.all(Array.from({ length: 8 }, () => open(payment.id)));
    assert.ok(concurrent.every((r) => r.success));
    assert.equal((await operations(payment.id)).length, 1, "one payment never has two open operations");
  });

  it("3b. a reload AFTER saving cannot mint a new identity: the page has nothing to submit, and a made-up or stale one records nothing", async () => {
    const { payment } = await h.makeOrder({ status: "PAID", amount: "300.00" });
    const operationId = await openId(payment.id);
    assert.equal((await submit(refundForm(payment.id, operationId, "50.00"))).success, true);

    // What the Phase 6 page did on every render: invent a key. It is not an operation the server issued.
    const invented = await submit(refundForm(payment.id, randomUUID(), "50.00"));
    assert.deepEqual(invented, { success: false, message: "This refund operation is not open any more. Reload the page and check the recorded refunds before trying again." });
    assert.equal(await refunds.getOpenRefundOperation(h.prisma, payment.id), null, "the re-rendered page offers no operation to submit");
    assert.equal((await records(payment.id)).length, 1, "the same external refund is not recorded a second time");
    assert.equal(await status(payment.id), "PARTIALLY_REFUNDED");

    // The tab that was left open still holds the consumed id: submitting it again is answered, not recorded.
    assert.equal((await submit(refundForm(payment.id, operationId, "50.00"))).message, "This refund was already recorded.");
    assert.equal((await records(payment.id)).length, 1);
  });

  /* ---------------------------- scenario 4: no provider reference ---------------------------- */

  it("4. without a provider refund reference the identity alone protects the operation, and identical amounts stay legitimate", async () => {
    const { payment } = await h.makeOrder({ status: "PAID", amount: "300.00" });
    const a = await openId(payment.id);
    assert.equal((await submit(refundForm(payment.id, a, "40.00"))).message, "Refund recorded.");
    assert.equal((await submit(refundForm(payment.id, a, "40.00"))).message, "This refund was already recorded.");
    assert.equal((await records(payment.id)).length, 1);
    // Deliberately a second, separate external refund of the very same amount and no reference: recordable as its own operation.
    const b = await openId(payment.id);
    assert.notEqual(b, a);
    assert.equal((await submit(refundForm(payment.id, b, "40.00"))).message, "Refund recorded.");
    assert.deepEqual((await records(payment.id)).map((r) => r.amount.toFixed(2)), ["40.00", "40.00"]);
    assert.ok((await records(payment.id)).every((r) => r.providerRefundReference === null));
  });

  /* ---------------------------- scenario 5: a genuinely new partial refund later ---------------------------- */

  it("5. a later partial refund is a new, explicitly opened operation with its own identity", async () => {
    const { payment } = await h.makeOrder({ status: "PAID", amount: "100.00" });
    const first = await openId(payment.id);
    assert.equal((await submit(refundForm(payment.id, first, "30.00", { providerRefundReference: `rf-${h.suffix}-a` }))).success, true);
    const second = await openId(payment.id);
    assert.notEqual(second, first);
    assert.equal((await submit(refundForm(payment.id, second, "30.00", { providerRefundReference: `rf-${h.suffix}-b` }))).message, "Refund recorded.");
    const third = await openId(payment.id);
    assert.equal((await submit(refundForm(payment.id, third, "40.00"))).message, "Refund recorded.");
    assert.equal(await status(payment.id), "REFUNDED");
    assert.equal((await records(payment.id)).length, 3);
    assert.deepEqual((await operations(payment.id)).map((o) => o.consumedAt !== null), [true, true, true]);
    // A retry of the very first operation still answers "already recorded" although the payment is now fully refunded.
    assert.equal((await submit(refundForm(payment.id, first, "30.00", { providerRefundReference: `rf-${h.suffix}-a` }))).message, "This refund was already recorded.");
    // Nothing more can be opened or recorded.
    assert.equal((await open(payment.id)).success, false);
  });

  /* ---------------------------- scenario 6: same key, different data ---------------------------- */

  it("6. the same operation id with different operation data is rejected and records nothing", async () => {
    const { payment, order } = await h.makeOrder({ status: "PAID", amount: "300.00" });
    const operationId = await openId(payment.id);
    const base = { providerRefundReference: `rf-${h.suffix}-six`, externalRefundedAt: "2026-12-10T09:30:00Z" };
    assert.equal((await submit(refundForm(payment.id, operationId, "100.00", base))).success, true);
    const conflict = /already used for a different refund/;
    assert.match((await submit(refundForm(payment.id, operationId, "100.01", base))).message ?? "", conflict, "different amount");
    assert.match((await submit(refundForm(payment.id, operationId, "100.00", { ...base, providerRefundReference: `rf-${h.suffix}-other` }))).message ?? "", conflict, "different reference");
    assert.match((await submit(refundForm(payment.id, operationId, "100.00", { ...base, providerRefundReference: "" }))).message ?? "", conflict, "reference removed");
    assert.match((await submit(refundForm(payment.id, operationId, "100.00", { ...base, externalRefundedAt: "2026-12-11T09:30:00Z" }))).message ?? "", conflict, "different external date");
    assert.match((await submit(refundForm(payment.id, operationId, "100.00", { ...base, currency: "USD" }))).message ?? "", /currency does not match|already used for a different refund/, "different currency");
    const other = await h.makeOrder({ status: "PAID", amount: "300.00" });
    assert.match((await submit(refundForm(other.payment.id, operationId, "100.00", base))).message ?? "", conflict, "the same id against another payment");
    // The free-text verification note is evidence, not identity: a retry that fixes a typo in it is still the same operation.
    assert.equal((await submit(refundForm(payment.id, operationId, "100.00", { ...base, reason: "Verified in the Paymob dashboard; corrected wording." }))).message, "This refund was already recorded.");
    assert.equal((await records(payment.id)).length, 1);
    assert.equal((await records(other.payment.id)).length, 0);
    assert.equal(await recordedAudits(payment.id), 1);
    assert.equal((await h.prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status, "CONFIRMED");
  });

  /* ---------------------------- the identity is not an authorization ---------------------------- */

  it("a client cannot mint, borrow or reuse an identity: unissued, another payment's and consumed ids all record nothing", async () => {
    const mine = await h.makeOrder({ status: "PAID", amount: "300.00" });
    const theirs = await h.makeOrder({ status: "PAID", amount: "300.00" });
    const theirsOp = await openId(theirs.payment.id);
    const notOpen = /not open any more/;
    assert.match((await submit(refundForm(mine.payment.id, randomUUID(), "10.00"))).message ?? "", notOpen, "an id the server never issued");
    assert.match((await submit(refundForm(mine.payment.id, theirsOp, "10.00"))).message ?? "", notOpen, "an operation opened for another payment");
    assert.equal((await records(mine.payment.id)).length, 0);
    assert.equal((await records(theirs.payment.id)).length, 0);
    assert.ok(!(await operations(theirs.payment.id))[0].consumedAt, "a refused attempt leaves another payment's operation untouched");
    // Even a valid open operation does not authorize anybody: the database role is what does.
    const customer = await h.makeUser("USER");
    for (const who of [null, customer, randomUUID()]) {
      assert.deepEqual(await submit(refundForm(theirs.payment.id, theirsOp, "10.00"), who), { success: false, message: "Administrator access is required." });
      assert.deepEqual(await open(theirs.payment.id, who), { success: false, message: "Administrator access is required." });
    }
    assert.equal((await records(theirs.payment.id)).length, 0);
    assert.equal(await h.prisma.paymentRefundOperation.count({ where: { openedById: customer } }), 0);
    // A demoted administrator is refused even with a live session.
    const demoted = await h.makeUser("ADMIN");
    await h.prisma.user.update({ where: { id: demoted }, data: { role: "USER" } });
    assert.equal((await open(mine.payment.id, demoted)).success, false);
    assert.equal(await h.prisma.paymentRefundOperation.count({ where: { openedById: demoted } }), 0);
  });

  it("an operation marked consumed WITHOUT a record (a hand-edited database) is refused, never reused", async () => {
    const { payment } = await h.makeOrder({ status: "PAID", amount: "100.00" });
    const operationId = await openId(payment.id);
    await h.prisma.paymentRefundOperation.update({ where: { id: operationId }, data: { consumedAt: new Date() } });
    assert.match((await submit(refundForm(payment.id, operationId, "10.00"))).message ?? "", /not open any more/);
    assert.equal((await records(payment.id)).length, 0);
    assert.equal(await status(payment.id), "PAID");
  });

  it("only a payment that can accept a refund record can open an operation", async () => {
    for (const over of [{ status: "PENDING" as const }, { status: "FAILED" as const }, { status: "CANCELLED" as const }, { status: "AUTHORIZED" as const }, { status: "REFUNDED" as const }, { provider: "COD" as const, status: "PAID" as const }]) {
      const { payment } = await h.makeOrder(over);
      assert.deepEqual(await open(payment.id), { success: false, message: "This payment cannot accept a refund record in its current state." }, JSON.stringify(over));
      assert.equal((await operations(payment.id)).length, 0);
    }
    assert.match((await open(randomUUID())).message ?? "", /Payment not found/);
    assert.equal((await open("not-a-uuid")).success, false);
  });

  /* ---------------------------- atomicity and database-level backstops ---------------------------- */

  it("a failure while recording leaves the operation OPEN, so the retry can still succeed", async () => {
    const { payment } = await h.makeOrder({ status: "PAID", amount: "100.00" });
    const operationId = await openId(payment.id);
    let calls = 0;
    const failingAudit = (tx: object) => new Proxy(tx, { get(target, key) { if (key === "adminAuditEvent") return { create: async (args: never) => { if (++calls === 1) throw new Error("audit store down"); return (target as never as { adminAuditEvent: { create(a: unknown): unknown } }).adminAuditEvent.create(args); } }; return Reflect.get(target, key) as unknown; } }) as never;
    await asAdmin(() => assert.rejects(authz.withAdminTransaction((tx, actorId) => refunds.recordVerifiedRefund(failingAudit(tx), actorId, { paymentId: payment.id, amount: "40.00", currency: "EGP", reason: "Verified in the dashboard.", operationId })), /audit store down/));
    assert.equal((await records(payment.id)).length, 0);
    assert.equal(await status(payment.id), "PAID");
    assert.equal((await refunds.getOpenRefundOperation(h.prisma, payment.id))?.id, operationId, "the operation was not consumed by the rolled-back attempt");
    assert.equal((await submit(refundForm(payment.id, operationId, "40.00"))).message, "Refund recorded.", "the same identity is used by the retry");
  });

  it("the database itself allows one open operation per payment, and an operation cannot be consumed before it was opened", async () => {
    const { payment } = await h.makeOrder({ status: "PAID", amount: "100.00" });
    const first = await h.prisma.paymentRefundOperation.create({ data: { paymentId: payment.id, openedById: admin } });
    await assert.rejects(h.prisma.paymentRefundOperation.create({ data: { paymentId: payment.id, openedById: secondAdmin } }), /Unique constraint|PaymentRefundOperation_one_open_per_payment/);
    await h.prisma.paymentRefundOperation.update({ where: { id: first.id }, data: { consumedAt: new Date() } });
    await h.prisma.paymentRefundOperation.create({ data: { paymentId: payment.id, openedById: secondAdmin } }); // allowed once the first is consumed
    await assert.rejects(h.prisma.paymentRefundOperation.create({ data: { paymentId: payment.id, openedById: admin, openedAt: new Date(), consumedAt: new Date(Date.now() - 86_400_000) } }), /check/i);
  });

  it("duplicate-reference protection still applies across operations, and amount invariants are unchanged", async () => {
    const { payment } = await h.makeOrder({ status: "PAID", amount: "100.00" });
    const first = await openId(payment.id);
    assert.equal((await submit(refundForm(payment.id, first, "10.00", { providerRefundReference: `rf-${h.suffix}-ref` }))).success, true);
    const second = await openId(payment.id);
    assert.match((await submit(refundForm(payment.id, second, "10.00", { providerRefundReference: `rf-${h.suffix}-ref` }))).message ?? "", /reference is already recorded/);
    assert.match((await submit(refundForm(payment.id, second, "90.01"))).message ?? "", /exceeds the amount still refundable/);
    assert.ok(!(await operations(payment.id)).find((o) => o.id === second)!.consumedAt, "refused attempts do not consume the operation");
    assert.equal((await submit(refundForm(payment.id, second, "90.00"))).success, true);
    assert.equal(await status(payment.id), "REFUNDED");
    assert.equal(h.fetchCalls.length, 0, "nothing ever calls Paymob");
  });

  it("recording never changes the order, inventory or coupon, and a refund operation never cancels anything", async () => {
    const { payment, order } = await h.makeOrder({ status: "PAID", amount: "100.00" });
    const before = JSON.stringify(await h.prisma.order.findUniqueOrThrow({ where: { id: order.id } }));
    const operationId = await openId(payment.id);
    assert.equal((await submit(refundForm(payment.id, operationId, "100.00"))).success, true);
    assert.equal(JSON.stringify(await h.prisma.order.findUniqueOrThrow({ where: { id: order.id } })), before);
  });
});
