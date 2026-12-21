// Phase 6: durable payment reconciliation cases against a real PostgreSQL database.
// See tests/helpers/phase6-db.ts for exactly what is real and what is simulated. NOT a real Paymob transaction.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { bootPhase6, databaseUrl, sessionUser, type Phase6Context } from "../helpers/phase6-db";

describe("Phase 6 reconciliation cases (real database)", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, () => {
  let h: Phase6Context;
  let actions: typeof import("../../lib/actions/reconciliation.actions");
  let authz: typeof import("../../lib/admin/authz");
  let recon: typeof import("../../lib/admin/reconciliation-admin");
  let reconService: typeof import("../../lib/payments/reconciliation");
  let admin: string;

  before(async () => {
    h = await bootPhase6();
    [actions, authz, recon, reconService] = await Promise.all([
      import("../../lib/actions/reconciliation.actions"), import("../../lib/admin/authz"),
      import("../../lib/admin/reconciliation-admin"), import("../../lib/payments/reconciliation"),
    ]);
    admin = await h.makeUser("ADMIN");
  });
  after(async () => { await h.cleanup(); });

  const caseFor = async (providerPaymentId: string | null) => (providerPaymentId ? h.cases({ providerPaymentId }) : Promise.resolve([]));
  const form = (fields: Record<string, string>) => { const data = new FormData(); for (const [k, v] of Object.entries(fields)) data.set(k, v); return data; };
  const asAdmin = <T>(fn: () => Promise<T>) => sessionUser.run(admin, fn);
  const statusOf = async (id: string) => (await h.prisma.payment.findUniqueOrThrow({ where: { id } })).status;

  /* ============================== every Phase 5.1 reason produces exactly one durable case ============================== */

  it("unknown_payment: an authenticated callback for a payment Nexora never created becomes an UNLINKED case", async () => {
    const real = await h.makeOrder({ status: "PENDING" });
    // The unsigned merchant_order_id names a REAL order; the signed order.id matches no payment. It must stay unlinked.
    const obj = h.transaction(real.order, { providerPaymentId: `90${h.next()}0001` });
    const providerPaymentId = String(obj.order.id);
    assert.equal((await h.deliver(obj)).json.result, "ignored");
    const [row, ...rest] = await caseFor(providerPaymentId);
    assert.equal(rest.length, 0);
    assert.equal(row.reason, "UNKNOWN_PAYMENT");
    assert.equal(row.status, "OPEN");
    assert.equal(row.paymentId, null, "an unmatched event is never linked");
    assert.equal(row.provider, "PAYMOB");
    assert.equal(row.eventStatus, "PAID");
    assert.equal(row.signedAmount?.toFixed(2), "250.00");
    assert.equal(row.currency, "EGP");
    assert.equal(await statusOf(real.payment.id), "PENDING", "the payment named by the unsigned reference is untouched");
    assert.equal(await h.prisma.paymentEvent.count({ where: { paymentId: real.payment.id } }), 0);
  });

  it("refund_reported: keeps the last verified status, stores NO refund amount and is linked by the authenticated id only", async () => {
    const { order, payment } = await h.makeOrder({ status: "PAID" });
    const obj = h.transaction(order, payment, { is_refunded: true, refunded_amount_cents: 99_999_999 });
    assert.equal((await h.deliver(obj)).json.result, "ignored");
    const [row] = await h.cases({ paymentId: payment.id, reason: "REFUND_REPORTED" });
    assert.ok(row);
    assert.equal(row.status, "OPEN");
    assert.equal(row.eventStatus, "REFUND_REPORTED");
    assert.equal(row.paymentStatusAtCapture, "PAID");
    // The only amount is the SIGNED transaction amount, never the unsigned refunded_amount_cents.
    assert.equal(row.signedAmount?.toFixed(2), "250.00");
    assert.equal(JSON.stringify(row).includes("99999999"), false);
    assert.equal(await statusOf(payment.id), "PAID");
    assert.equal(await h.prisma.paymentRefundRecord.count({ where: { paymentId: payment.id } }), 0, "REFUND_REPORTED never creates a verified refund");
  });

  it("integration_mismatch: an HMAC-valid callback from another integration opens a case and changes nothing", async () => {
    const { order, payment } = await h.makeOrder({ status: "PENDING" });
    const obj = h.transaction(order, payment, { integration_id: 111111 });
    const before = JSON.stringify(await h.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } }));
    assert.equal((await h.deliver(obj)).json.result, "ignored");
    const rows = await h.cases({ providerPaymentId: payment.providerPaymentId, reason: "INTEGRATION_MISMATCH" });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].paymentId, null, "an integration mismatch is never linked to a payment");
    assert.equal(JSON.stringify(await h.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })), before);
    assert.equal((await h.prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status, "CONFIRMED");
    assert.equal(await h.prisma.paymentEvent.count({ where: { paymentId: payment.id } }), 0);
  });

  it("child_transaction: opens a case linked by the exact authenticated Paymob order id and applies no transition", async () => {
    const { order, payment } = await h.makeOrder({ status: "PAID" });
    const obj = h.transaction(order, payment, { has_parent_transaction: true, parent_transaction: 12345 });
    assert.equal((await h.deliver(obj)).json.result, "ignored");
    const [row] = await h.cases({ providerPaymentId: payment.providerPaymentId, reason: "CHILD_TRANSACTION" });
    assert.ok(row);
    assert.equal(row.paymentId, payment.id, "linked by the authenticated provider payment id");
    assert.equal(row.signedAmount, null, "no amount is taken from a child transaction");
    assert.equal(await statusOf(payment.id), "PAID");
  });

  it("transition_not_allowed: a PAID event on a CANCELLED payment is held for review", async () => {
    const { order, payment } = await h.makeOrder({ status: "CANCELLED", orderStatus: "CANCELLED" });
    assert.equal((await h.deliver(h.transaction(order, payment))).json.result, "ignored");
    const rows = await h.cases({ paymentId: payment.id });
    assert.deepEqual(rows.map((r) => r.reason), ["TRANSITION_NOT_ALLOWED"]);
    assert.equal(rows[0].paymentStatusAtCapture, "CANCELLED");
    assert.equal(await statusOf(payment.id), "CANCELLED");
  });

  it("already_collected: a second payment on an already collected order is held, including after a refund was recorded", async () => {
    const first = await h.makeOrder({ status: "PAID" });
    const second = await h.prisma.payment.create({ data: { orderId: first.order.id, provider: "PAYMOB", method: "ONLINE", status: "PENDING", amount: "250.00", currency: "EGP", providerPaymentId: `p6${h.suffix}${h.next()}`.replace(/\D/g, "") + "7", idempotencyKey: randomUUID() } });
    const obj = h.transaction(first.order, second);
    assert.equal((await h.deliver(obj)).json.result, "ignored");
    assert.deepEqual((await h.cases({ paymentId: second.id })).map((r) => r.reason), ["ALREADY_COLLECTED"]);
    assert.equal(await statusOf(second.id), "PENDING");

    // Phase 6: once the first payment is fully REFUNDED it has left PAID, but it WAS collected, so the guard still holds.
    const third = await h.prisma.payment.create({ data: { orderId: first.order.id, provider: "PAYMOB", method: "ONLINE", status: "PENDING", amount: "250.00", currency: "EGP", providerPaymentId: `${Date.now()}${h.next()}`, idempotencyKey: randomUUID() } });
    await h.prisma.payment.update({ where: { id: first.payment.id }, data: { status: "REFUNDED" } });
    assert.equal((await h.deliver(h.transaction(first.order, third))).json.result, "ignored");
    assert.deepEqual((await h.cases({ paymentId: third.id })).map((r) => r.reason), ["ALREADY_COLLECTED"]);
    assert.equal(await statusOf(third.id), "PENDING");
  });

  it("second_collection: a different successful transaction on an already PAID payment is held", async () => {
    const { order, payment } = await h.makeOrder({ status: "PAID" });
    assert.equal((await h.deliver(h.transaction(order, payment))).json.result, "ignored");
    assert.deepEqual((await h.cases({ paymentId: payment.id })).map((r) => r.reason), ["SECOND_COLLECTION"]);
    assert.equal(await statusOf(payment.id), "PAID");
  });

  it("amount_mismatch and currency_mismatch: a signed PAID event that disagrees with the payment is held, never applied", async () => {
    const wrongAmount = await h.makeOrder({ status: "PENDING" });
    await h.deliver(h.transaction(wrongAmount.order, wrongAmount.payment, { amount_cents: 100 }));
    assert.deepEqual((await h.cases({ paymentId: wrongAmount.payment.id })).map((r) => r.reason), ["AMOUNT_MISMATCH"]);
    assert.equal(await statusOf(wrongAmount.payment.id), "PENDING");

    const wrongCurrency = await h.makeOrder({ status: "PENDING" });
    await h.deliver(h.transaction(wrongCurrency.order, wrongCurrency.payment, { currency: "USD" }));
    assert.deepEqual((await h.cases({ paymentId: wrongCurrency.payment.id })).map((r) => r.reason), ["CURRENCY_MISMATCH"]);
    assert.equal(await statusOf(wrongCurrency.payment.id), "PENDING");
  });

  it("second_collection_race: the persisted case is idempotent and linked by the matched payment", async () => {
    const { payment } = await h.makeOrder({ status: "PAID" });
    const input = { provider: "PAYMOB" as const, reason: "second_collection_race" as const, eventType: "TRANSACTION", eventStatus: "PAID", providerPaymentId: payment.providerPaymentId, providerEventId: `transaction:${h.nextTxn()}:PAID:${h.suffix}`, payment: { id: payment.id, status: payment.status }, signedAmountCents: 25000, currency: "EGP" };
    assert.deepEqual(await reconService.recordReconciliationCase(h.prisma, input), { created: true });
    assert.deepEqual(await reconService.recordReconciliationCase(h.prisma, input), { created: false });
    const rows = await h.cases({ paymentId: payment.id, reason: "SECOND_COLLECTION_RACE" });
    assert.equal(rows.length, 1);
  });

  it("concurrent PAID events for two payments of one order: exactly one collection, the other is durably held", async () => {
    const first = await h.makeOrder({ status: "PENDING" });
    const second = await h.prisma.payment.create({ data: { orderId: first.order.id, provider: "PAYMOB", method: "ONLINE", status: "PENDING", amount: "250.00", currency: "EGP", providerPaymentId: `${Date.now()}${h.next()}`, idempotencyKey: randomUUID() } });
    const results = await Promise.all([h.deliver(h.transaction(first.order, first.payment)), h.deliver(h.transaction(first.order, second))]);
    assert.deepEqual(results.map((r) => r.status), [200, 200]);
    const statuses = (await h.prisma.payment.findMany({ where: { orderId: first.order.id } })).map((p) => p.status).sort();
    assert.deepEqual(statuses, ["PAID", "PENDING"]);
    const held = await h.cases({ paymentId: { in: [first.payment.id, second.id] } });
    assert.equal(held.length, 1);
    assert.ok(["ALREADY_COLLECTED", "SECOND_COLLECTION_RACE"].includes(held[0].reason), held[0].reason);
  });

  /* ============================== idempotency ============================== */

  it("a redelivered callback never opens a second case; ten concurrent deliveries open exactly one", async () => {
    const { order, payment } = await h.makeOrder({ status: "PAID" });
    const obj = h.transaction(order, payment, { is_refunded: true });
    assert.equal((await h.deliver(obj)).status, 200);
    assert.equal((await h.deliver(obj)).status, 200);
    assert.equal((await h.cases({ paymentId: payment.id })).length, 1);

    const unknown = h.transaction(order, { providerPaymentId: `91${h.next()}9` });
    const burst = await Promise.all(Array.from({ length: 10 }, () => h.deliver(unknown)));
    assert.ok(burst.every((r) => r.status === 200 && r.json.result === "ignored"));
    assert.equal((await caseFor(String(unknown.order.id))).length, 1);
  });

  /* ============================== authenticity ============================== */

  it("a request with an invalid or missing HMAC creates no case and stores nothing", async () => {
    const { order, payment } = await h.makeOrder({ status: "PAID" });
    const refundReport = h.transaction(order, payment, { is_refunded: true });
    const unknownObj = h.transaction(order, { providerPaymentId: `92${h.next()}3` });
    const mismatch = h.transaction(order, payment, { integration_id: 222222 });
    const child = h.transaction(order, payment, { has_parent_transaction: true });
    for (const obj of [refundReport, unknownObj, mismatch, child]) {
      for (const hmac of ["0".repeat(128), null as string | null]) {
        const response = await h.deliver(obj, { hmac });
        assert.ok(response.status >= 400 && response.status < 500, `status ${response.status}`);
      }
    }
    assert.equal(await h.prisma.paymentReconciliationCase.count({ where: { OR: [{ paymentId: payment.id }, { providerPaymentId: { in: [String(unknownObj.order.id), payment.providerPaymentId!] } }] } }), 0);
    assert.equal(await statusOf(payment.id), "PAID");
  });

  it("an authenticated but unsupported callback type is not stored as a case", async () => {
    const { order, payment } = await h.makeOrder({ status: "PAID" });
    const obj = h.transaction(order, payment);
    await h.deliver(obj, { type: "TOKEN" });
    assert.equal(await h.prisma.paymentReconciliationCase.count({ where: { providerPaymentId: payment.providerPaymentId } }), 0);
  });

  it("stores no raw callback, secret or customer data", async () => {
    const { order, payment } = await h.makeOrder({ status: "PAID" });
    await h.deliver(h.transaction(order, payment, { is_refunded: true, billing_data: { first_name: "Secret", street: "9 Private Rd" } }));
    const [row] = await h.cases({ paymentId: payment.id });
    const text = JSON.stringify(row);
    for (const needle of ["Secret", "Private", "2346", "MasterCard", "hmac", "sk_test", "9 Private", "billing"]) assert.equal(text.includes(needle), false, needle);
    assert.deepEqual(Object.keys(row).sort(), ["createdAt", "currency", "dedupeKey", "eventStatus", "eventType", "id", "linkNote", "linkedAt", "linkedById", "linkedManually", "paymentId", "paymentStatusAtCapture", "provider", "providerEventId", "providerPaymentId", "reason", "resolutionNote", "resolvedAt", "resolvedById", "reviewedAt", "reviewedById", "signedAmount", "status", "updatedAt"]);
  });

  /* ============================== database rules ============================== */

  it("the database rejects a closed case without a note, a manual link without an explanation, and a lone amount", async () => {
    const { payment } = await h.makeOrder({ status: "PAID" });
    const base = { provider: "PAYMOB" as const, reason: "AMOUNT_MISMATCH" as const, eventType: "TRANSACTION", providerEventId: `x:${h.suffix}:` };
    const make = (extra: Record<string, unknown>, n: number) => h.prisma.paymentReconciliationCase.create({ data: { ...base, dedupeKey: `PAYMOB:amount_mismatch:${h.suffix}:${h.next()}:${n}`, providerEventId: `x:${h.suffix}:${n}`, ...extra } as never });
    await assert.rejects(make({ status: "RESOLVED", resolvedAt: new Date(), resolvedById: admin, resolutionNote: "  " }, 1), /check/i);
    await assert.rejects(make({ status: "RESOLVED" }, 2), /check/i);
    await assert.rejects(make({ status: "OPEN", resolvedAt: new Date() }, 3), /check/i);
    await assert.rejects(make({ status: "UNDER_REVIEW" }, 4), /check/i);
    await assert.rejects(make({ linkedManually: true, paymentId: payment.id, linkedById: admin, linkedAt: new Date(), linkNote: "" }, 5), /check/i);
    await assert.rejects(make({ signedAmount: "1.00" }, 6), /check/i);
    await assert.rejects(make({ signedAmount: "-1.00", currency: "EGP" }, 7), /check/i);
  });

  it("the backlog backfill in the migration turns Phase 5.1 REFUND_REPORTED events into cases, once", async () => {
    const { payment } = await h.makeOrder({ status: "PAID" });
    const eventId = `transaction:${h.nextTxn()}:REFUND_REPORTED`;
    await h.prisma.paymentEvent.create({ data: { paymentId: payment.id, provider: "PAYMOB", providerEventId: eventId, eventType: "TRANSACTION", processedAt: new Date("2026-12-01T10:00:00Z") } });
    const sql = fs.readFileSync(path.resolve(__dirname, "../../prisma/migrations/20261213090000_payment_reconciliation_and_refunds/migration.sql"), "utf8");
    const backfill = sql.slice(sql.indexOf('INSERT INTO "PaymentReconciliationCase"'));
    await h.pool.query(backfill);
    await h.pool.query(backfill);
    const rows = await h.cases({ paymentId: payment.id });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].reason, "REFUND_REPORTED");
    assert.equal(rows[0].status, "OPEN");
    assert.equal(rows[0].dedupeKey, reconService.caseDedupeKey("PAYMOB", "refund_reported", eventId));
    assert.equal(rows[0].signedAmount, null);
    // The live webhook for the same event must now collapse onto the backfilled case instead of opening a second one.
    await reconService.recordReconciliationCase(h.prisma, { provider: "PAYMOB", reason: "refund_reported", eventType: "TRANSACTION", providerEventId: eventId, payment: { id: payment.id, status: "PAID" } });
    assert.equal((await h.cases({ paymentId: payment.id })).length, 1);
  });

  /* ============================== admin workflow ============================== */

  async function openRefundCase() {
    const made = await h.makeOrder({ status: "PAID" });
    await h.deliver(h.transaction(made.order, made.payment, { is_refunded: true }));
    const [row] = await h.cases({ paymentId: made.payment.id });
    return { ...made, caseId: row.id };
  }

  it("a case moves OPEN -> UNDER_REVIEW -> RESOLVED/DISMISSED, each step audited with the server-derived actor", async () => {
    const { order, payment } = await h.makeOrder({ status: "PENDING" });
    await h.deliver(h.transaction(order, payment, { amount_cents: 1 }));
    const [row] = await h.cases({ paymentId: payment.id });

    const started = await asAdmin(() => actions.startCaseReviewAction({}, form({ caseId: row.id })));
    assert.equal(started.success, true);
    assert.equal((await h.prisma.paymentReconciliationCase.findUniqueOrThrow({ where: { id: row.id } })).status, "UNDER_REVIEW");
    assert.equal((await asAdmin(() => actions.startCaseReviewAction({}, form({ caseId: row.id })))).success, false, "cannot start twice");

    const noNote = await asAdmin(() => actions.closeReconciliationCaseAction({}, form({ caseId: row.id, outcome: "DISMISSED", note: "short", confirmReviewed: "on" })));
    assert.equal(noNote.success, false);
    assert.ok(noNote.fieldErrors?.note);
    const noConfirm = await asAdmin(() => actions.closeReconciliationCaseAction({}, form({ caseId: row.id, outcome: "DISMISSED", note: "Provider dashboard checked, nothing to do.", })));
    assert.equal(noConfirm.success, false);
    assert.equal((await h.prisma.paymentReconciliationCase.findUniqueOrThrow({ where: { id: row.id } })).status, "UNDER_REVIEW", "invalid requests do not mutate");

    const closed = await asAdmin(() => actions.closeReconciliationCaseAction({}, form({ caseId: row.id, outcome: "DISMISSED", note: "Paymob dashboard shows a 1 piastre test transaction.", confirmReviewed: "on" })));
    assert.equal(closed.success, true);
    const final = await h.prisma.paymentReconciliationCase.findUniqueOrThrow({ where: { id: row.id } });
    assert.equal(final.status, "DISMISSED");
    assert.equal(final.resolvedById, admin);
    assert.ok(final.resolvedAt && final.reviewedAt);
    assert.match(final.resolutionNote ?? "", /test transaction/);
    assert.equal((await asAdmin(() => actions.closeReconciliationCaseAction({}, form({ caseId: row.id, outcome: "RESOLVED", note: "Trying to reopen a closed case.", confirmReviewed: "on" })))).success, false, "a closed case is final");

    const audit = await h.auditOf("PaymentReconciliationCase", row.id);
    assert.deepEqual(audit.map((a) => a.action), ["reconciliation.case_status_changed", "reconciliation.case_dismissed"]);
    assert.ok(audit.every((a) => a.actorId === admin));
  });

  it("a refund report cannot be resolved without a recorded refund, or dismissed without confirming none exists", async () => {
    const { caseId, payment } = await openRefundCase();
    const resolve = await asAdmin(() => actions.closeReconciliationCaseAction({}, form({ caseId, outcome: "RESOLVED", note: "Marking this resolved without a record.", confirmReviewed: "on" })));
    assert.equal(resolve.success, false);
    assert.match(resolve.message ?? "", /Record a verified refund/);
    const dismiss = await asAdmin(() => actions.closeReconciliationCaseAction({}, form({ caseId, outcome: "DISMISSED", note: "Dismissing without confirming the dashboard.", confirmReviewed: "on" })));
    assert.equal(dismiss.success, false);
    assert.equal((await h.prisma.paymentReconciliationCase.findUniqueOrThrow({ where: { id: caseId } })).status, "OPEN");

    const confirmed = await asAdmin(() => actions.closeReconciliationCaseAction({}, form({ caseId, outcome: "DISMISSED", note: "Dashboard shows no refund for this payment.", confirmReviewed: "on", confirmNoRefund: "on" })));
    assert.equal(confirmed.success, true);
    assert.equal(await statusOf(payment.id), "PAID", "dismissal changes no financial state");
  });

  it("manual link: needs confirmation, an explanation and a compatible payment; changes nothing about the payment; is audited", async () => {
    const unknownEvent = h.transaction((await h.makeOrder({ status: "PENDING" })).order, { providerPaymentId: `93${h.next()}1` });
    await h.deliver(unknownEvent);
    const [row] = await caseFor(String(unknownEvent.order.id));
    const target = await h.makeOrder({ status: "PAID", providerPaymentId: null });
    const other = await h.makeOrder({ status: "PAID" }); // already stores a DIFFERENT provider payment id
    const cod = await h.makeOrder({ status: "PENDING", provider: "COD" });
    const link = (paymentId: string, extra: Record<string, string> = {}) => asAdmin(() => actions.linkReconciliationCaseAction({}, form({ caseId: row.id, paymentId, explanation: "Matched in the Paymob dashboard by amount and time.", confirmVerified: "on", ...extra })));

    assert.equal((await link(target.payment.id, { confirmVerified: "" })).success, false);
    assert.equal((await link(target.payment.id, { explanation: "ok" })).success, false);
    assert.equal((await link(randomUUID())).success, false, "unknown payment");
    assert.equal((await link(other.payment.id)).success, false, "contradicts the payment's own provider id");
    assert.equal((await link(cod.payment.id)).success, false, "other provider");
    assert.equal((await link("not-a-uuid")).success, false);
    assert.equal((await h.prisma.paymentReconciliationCase.findUniqueOrThrow({ where: { id: row.id } })).paymentId, null);

    const before = JSON.stringify(await h.prisma.payment.findUniqueOrThrow({ where: { id: target.payment.id } }));
    assert.equal((await link(target.payment.id)).success, true);
    const linked = await h.prisma.paymentReconciliationCase.findUniqueOrThrow({ where: { id: row.id } });
    assert.equal(linked.paymentId, target.payment.id);
    assert.equal(linked.linkedManually, true);
    assert.equal(linked.linkedById, admin);
    assert.equal(JSON.stringify(await h.prisma.payment.findUniqueOrThrow({ where: { id: target.payment.id } })), before, "linking is not a state transition");
    assert.equal((await link(target.payment.id)).success, false, "already linked");
    assert.deepEqual((await h.auditOf("PaymentReconciliationCase", row.id)).map((a) => a.action), ["reconciliation.case_linked"]);
  });

  it("a failing audit insert rolls the case change back", async () => {
    const { order, payment } = await h.makeOrder({ status: "PENDING" });
    await h.deliver(h.transaction(order, payment, { amount_cents: 7 }));
    const [row] = await h.cases({ paymentId: payment.id });
    const failingAudit = (tx: object) => new Proxy(tx, { get(target, key) { if (key === "adminAuditEvent") return { create: async () => { throw new Error("audit store down"); } }; const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value; } }) as never;
    await asAdmin(async () => {
      await assert.rejects(authz.withAdminTransaction((tx, actorId) => recon.closeCase(failingAudit(tx), actorId, { caseId: row.id, outcome: "RESOLVED", note: "This must roll back entirely.", confirmNoRefund: false })), /audit store down/);
      await assert.rejects(authz.withAdminTransaction((tx, actorId) => recon.startCaseReview(failingAudit(tx), actorId, row.id)), /audit store down/);
    });
    const after = await h.prisma.paymentReconciliationCase.findUniqueOrThrow({ where: { id: row.id } });
    assert.equal(after.status, "OPEN");
    assert.equal(after.resolvedAt, null);
    assert.equal((await h.auditOf("PaymentReconciliationCase", row.id)).length, 0);
  });

  /* ============================== read side: bounded filters and search ============================== */

  it("lists cases with bounded filters: status default, reason, provider, date range, safe search and page clamping", async () => {
    const { order, payment } = await h.makeOrder({ status: "PAID" });
    await h.deliver(h.transaction(order, payment, { is_refunded: true }));
    const [row] = await h.cases({ paymentId: payment.id });

    const base = recon.parseCaseFilters({});
    assert.equal(base.status, "ACTIVE");
    assert.equal(recon.parseCaseFilters({ status: "bogus", reason: "x'; DROP TABLE", provider: "NOPE", page: "-5", from: "2026-02-31", q: "a".repeat(500) }).q.length, 100);
    const hostile = recon.parseCaseFilters({ status: "bogus", reason: "x", provider: "NOPE", page: "-5", from: "2026-02-31" });
    assert.deepEqual([hostile.status, hostile.reason, hostile.provider, hostile.page, hostile.from], ["ACTIVE", undefined, undefined, 1, undefined]);

    const byOrder = await recon.listReconciliationCases(recon.parseCaseFilters({ q: order.orderNumber.toLowerCase(), status: "ALL" }));
    assert.deepEqual(byOrder.items.map((i) => i.id), [row.id]);
    assert.equal(byOrder.items[0].paymentCents, 25000);
    assert.equal(byOrder.items[0].refundedCents, 0);
    assert.equal(byOrder.items[0].remainingCents, 25000);
    assert.equal((await recon.listReconciliationCases(recon.parseCaseFilters({ q: payment.providerPaymentId!, reason: "REFUND_REPORTED", provider: "PAYMOB" }))).total, 1);
    assert.equal((await recon.listReconciliationCases(recon.parseCaseFilters({ q: payment.providerPaymentId!, reason: "AMOUNT_MISMATCH" }))).total, 0);
    assert.equal((await recon.listReconciliationCases(recon.parseCaseFilters({ q: payment.id, status: "RESOLVED" }))).total, 0);
    const day = row.createdAt.toISOString().slice(0, 10);
    assert.equal((await recon.listReconciliationCases(recon.parseCaseFilters({ q: payment.id, from: day, to: day }))).total, 1, "to is inclusive of the whole day");
    assert.equal((await recon.listReconciliationCases(recon.parseCaseFilters({ q: payment.id, from: "2001-01-01", to: "2001-01-02" }))).total, 0);
    const clamped = await recon.listReconciliationCases(recon.parseCaseFilters({ q: payment.id, page: "9999" }));
    assert.equal(clamped.page, 1);
    assert.equal(clamped.items.length, 1);
    const detail = await recon.getReconciliationCaseDetail(row.id);
    assert.equal(detail?.payment?.order.orderNumber, order.orderNumber);
    assert.equal(await recon.getReconciliationCaseDetail("not-a-uuid"), null);
  });
});
