// Phase 6.1 (finding B): the reconciliation note rules are enforced BY POSTGRESQL, not only by the application's Zod validation.
//
// The Phase 6 constraints tested `char_length(btrim("resolutionNote")) > 0` and `char_length(btrim("linkNote")) > 0` on NULLABLE
// columns. For a NULL note that expression is NULL, and a CHECK that evaluates to NULL is ACCEPTED, so a closed case without a
// note, or a manual link without a note, got through. Migration 20261215091000 replaces both constraints.
//
// Everything below writes with raw SQL on purpose: it must reach the database without passing through any application code.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { bootPhase6, databaseUrl, sessionUser, type Phase6Context } from "../helpers/phase6-db";

const MIGRATIONS = path.resolve(__dirname, "../../prisma/migrations");
const NOTE_CHECKS_MIGRATION = "20261215091000_reconciliation_note_checks";

describe("Phase 6.1 reconciliation note CHECK constraints (real PostgreSQL)", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, () => {
  let h: Phase6Context;
  let admin: string;
  let paymentId: string;
  let actions: typeof import("../../lib/actions/reconciliation.actions");

  before(async () => {
    h = await bootPhase6();
    actions = await import("../../lib/actions/reconciliation.actions");
    admin = await h.makeUser("ADMIN");
    paymentId = (await h.makeOrder({ status: "PAID" })).payment.id;
  });
  /** Raw cases reference the test administrator and payment, so they go first. */
  after(async () => { await h.pool.query(`DELETE FROM "PaymentReconciliationCase" WHERE "dedupeKey" LIKE 'p61:%'`); await h.cleanup(); });

  /** Insert a case with raw SQL; returns the database error text, or null when the row was accepted. */
  async function rawInsert(columns: Record<string, unknown>): Promise<string | null> {
    const base: Record<string, unknown> = { dedupeKey: `p61:${randomUUID()}`, provider: "PAYMOB", reason: "UNKNOWN_PAYMENT", eventType: "TRANSACTION", providerEventId: `transaction:p61-${randomUUID()}`, updatedAt: new Date(), ...columns };
    const names = Object.keys(base);
    const sql = `INSERT INTO "PaymentReconciliationCase" (${names.map((n) => `"${n}"`).join(", ")}) VALUES (${names.map((_, i) => `$${i + 1}${["provider"].includes(names[i]) ? '::"PaymentProvider"' : names[i] === "reason" ? '::"ReconciliationReason"' : names[i] === "status" ? '::"ReconciliationCaseStatus"' : ""}`).join(", ")})`;
    try { await h.pool.query(sql, names.map((n) => base[n])); return null; } catch (error) { return (error as Error).message; }
  }

  const closed = (status: "RESOLVED" | "DISMISSED", note: unknown) => ({ status, resolvedAt: new Date(), resolvedById: admin, resolutionNote: note });
  const linked = (note: unknown) => ({ paymentId, linkedManually: true, linkedById: admin, linkedAt: new Date(), linkNote: note });

  it("rejects a RESOLVED or DISMISSED case whose resolution note is NULL, empty or only whitespace", async () => {
    for (const status of ["RESOLVED", "DISMISSED"] as const) {
      for (const note of [null, "", "   ", "\n\t "]) {
        const error = await rawInsert(closed(status, note));
        assert.match(error ?? "ACCEPTED", /PaymentReconciliation[Cc]ase_resolution_check/, `${status} with note ${JSON.stringify(note)} must be rejected`);
      }
      assert.equal(await rawInsert(closed(status, "Checked in the Paymob dashboard: no refund was made.")), null, `${status} with a real note is accepted`);
    }
  });

  it("rejects the same thing as an UPDATE of an open case (the path the application actually uses)", async () => {
    assert.equal(await rawInsert({ dedupeKey: "p61:update-case", status: "OPEN" }), null);
    for (const note of [null, "", "  "]) {
      await assert.rejects(h.pool.query(`UPDATE "PaymentReconciliationCase" SET "status" = 'RESOLVED', "resolvedAt" = now(), "resolvedById" = $1, "resolutionNote" = $2 WHERE "dedupeKey" = 'p61:update-case'`, [admin, note]), /resolution_check/, JSON.stringify(note));
    }
    assert.equal((await h.pool.query(`SELECT "status" FROM "PaymentReconciliationCase" WHERE "dedupeKey" = 'p61:update-case'`)).rows[0].status, "OPEN");
    await h.pool.query(`UPDATE "PaymentReconciliationCase" SET "status" = 'RESOLVED', "resolvedAt" = now(), "resolvedById" = $1, "resolutionNote" = 'Verified and settled.' WHERE "dedupeKey" = 'p61:update-case'`, [admin]);
    // Clearing the note of an already closed case is refused too.
    await assert.rejects(h.pool.query(`UPDATE "PaymentReconciliationCase" SET "resolutionNote" = NULL WHERE "dedupeKey" = 'p61:update-case'`), /resolution_check/);
  });

  it("rejects a manual link whose note is NULL, empty or only whitespace, and accepts a real one", async () => {
    for (const note of [null, "", "   ", "\t\n"]) {
      const error = await rawInsert(linked(note));
      assert.match(error ?? "ACCEPTED", /PaymentReconciliation[Cc]ase_manual_link_check/, `manual link with note ${JSON.stringify(note)} must be rejected`);
    }
    assert.equal(await rawInsert(linked("Linked after matching the amount and the order in the Paymob dashboard.")), null);
    // A manual link also still needs the payment, the administrator and the time.
    assert.match((await rawInsert({ linkedManually: true, linkedById: admin, linkedAt: new Date(), linkNote: "No payment attached." })) ?? "ACCEPTED", /manual_link_check/);
    assert.match((await rawInsert({ paymentId, linkedManually: true, linkedAt: new Date(), linkNote: "No administrator." })) ?? "ACCEPTED", /manual_link_check/);
    assert.match((await rawInsert({ paymentId, linkedManually: true, linkedById: admin, linkNote: "No time." })) ?? "ACCEPTED", /manual_link_check/);
  });

  it("does not require a note for a case the system linked automatically, or for one that is still open", async () => {
    assert.equal(await rawInsert({ paymentId, linkedManually: false, linkNote: null }), null, "an automatic link carries no note");
    assert.equal(await rawInsert({ status: "OPEN", resolutionNote: null }), null);
    assert.equal(await rawInsert({ status: "UNDER_REVIEW", reviewedAt: new Date(), reviewedById: admin }), null);
    // The older rules keep working: an open case has not been resolved, and a case under review names its reviewer.
    assert.match((await rawInsert({ status: "OPEN", resolvedAt: new Date() })) ?? "ACCEPTED", /resolution_check/);
    assert.match((await rawInsert({ status: "UNDER_REVIEW" })) ?? "ACCEPTED", /review_check/);
  });

  it("applies the same whitespace rule to the refund record's reason and optional provider reference", async () => {
    const { payment } = await h.makeOrder({ status: "PAID", amount: "100.00" });
    const insert = async (reason: unknown, reference: unknown) => {
      try { await h.pool.query(`INSERT INTO "PaymentRefundRecord" ("paymentId","provider","amount","currency","providerRefundReference","reason","idempotencyKey","recordedById") VALUES ($1,'PAYMOB',1.00,'EGP',$2,$3,$4,$5)`, [payment.id, reference, reason, randomUUID(), admin]); return null; } catch (error) { return (error as Error).message; }
    };
    for (const reason of ["", "   ", "\t\n", null]) assert.match((await insert(reason, null)) ?? "ACCEPTED", /reason_not_blank_check|null value/, JSON.stringify(reason));
    for (const reference of ["", "  ", "\t"]) assert.match((await insert("Verified in the dashboard.", reference)) ?? "ACCEPTED", /reference_not_blank_check/, JSON.stringify(reference));
    assert.equal(await insert("Verified in the dashboard.", null), null);
    assert.equal(await insert("Verified in the dashboard.", `rf-${h.suffix}-p61`), null);
  });

  it("legitimate review, resolve, dismiss and link operations still work through the real actions and store their notes", async () => {
    const form = (fields: Record<string, string>) => { const data = new FormData(); for (const [k, v] of Object.entries(fields)) data.set(k, v); return data; };
    const asAdmin = <T>(fn: () => Promise<T>) => sessionUser.run(admin, fn);
    const { payment, order } = await h.makeOrder({ status: "PAID", amount: "150.00" });

    // review -> resolve with a recorded refund
    await h.deliver(h.transaction(order, payment, { is_refunded: true }));
    const [reported] = await h.cases({ paymentId: payment.id });
    assert.equal((await asAdmin(() => actions.startCaseReviewAction({}, form({ caseId: reported.id })))).success, true);
    await asAdmin(() => actions.openRefundOperationAction({}, form({ paymentId: payment.id })));
    const operation = await h.prisma.paymentRefundOperation.findFirstOrThrow({ where: { paymentId: payment.id, consumedAt: null } });
    assert.equal((await asAdmin(() => actions.recordRefundAction({}, form({ paymentId: payment.id, caseId: reported.id, amount: "20.00", currency: "EGP", reason: "Verified in the Paymob dashboard, refund completed.", confirmVerified: "on", operationId: operation.id })))).success, true);
    assert.equal((await asAdmin(() => actions.closeReconciliationCaseAction({}, form({ caseId: reported.id, outcome: "RESOLVED", note: "Refund of 20.00 recorded and matched.", confirmReviewed: "on" })))).success, true);
    const resolved = await h.prisma.paymentReconciliationCase.findUniqueOrThrow({ where: { id: reported.id } });
    assert.equal(resolved.status, "RESOLVED");
    assert.equal(resolved.resolutionNote, "Refund of 20.00 recorded and matched.");

    // dismiss (no refund) on a second case
    const second = await h.makeOrder({ status: "PAID", amount: "90.00" });
    await h.deliver(h.transaction(second.order, second.payment, { is_refunded: true }));
    const [toDismiss] = await h.cases({ paymentId: second.payment.id });
    assert.equal((await asAdmin(() => actions.closeReconciliationCaseAction({}, form({ caseId: toDismiss.id, outcome: "DISMISSED", note: "The provider dashboard shows no refund.", confirmReviewed: "on", confirmNoRefund: "on" })))).success, true);
    assert.equal((await h.prisma.paymentReconciliationCase.findUniqueOrThrow({ where: { id: toDismiss.id } })).resolutionNote, "The provider dashboard shows no refund.");

    // manual link of an unlinked case
    const orphan = await h.makeOrder({ status: "PAID", amount: "60.00", providerPaymentId: null });
    await h.pool.query(`INSERT INTO "PaymentReconciliationCase" ("dedupeKey","provider","reason","eventType","providerEventId","updatedAt") VALUES ($1,'PAYMOB','UNKNOWN_PAYMENT','TRANSACTION',$2,now())`, [`p61:link-${randomUUID()}`, `transaction:p61-${randomUUID()}`]);
    const [unlinked] = (await h.pool.query(`SELECT "id" FROM "PaymentReconciliationCase" WHERE "dedupeKey" LIKE 'p61:link-%' ORDER BY "createdAt" DESC LIMIT 1`)).rows;
    assert.equal((await asAdmin(() => actions.linkReconciliationCaseAction({}, form({ caseId: unlinked.id, paymentId: orphan.payment.id, explanation: "Matched on amount and order in the dashboard.", confirmVerified: "on" })))).success, true);
    const link = await h.prisma.paymentReconciliationCase.findUniqueOrThrow({ where: { id: unlinked.id } });
    assert.equal(link.linkedManually, true);
    assert.equal(link.linkNote, "Matched on amount and order in the dashboard.");
    await h.pool.query(`DELETE FROM "PaymentReconciliationCase" WHERE "id" = $1`, [unlinked.id]);
  });
});

/* ---------------------------------------------------------------------------------------------------------------------
 * The migration itself, applied to data that already exists. It builds a private schema (needs CREATE SCHEMA only), replays
 * every migration up to and including the first Phase 6.1 migration, seeds rows the Phase 6 database accepted, applies the
 * note-check migration exactly as written, and checks that valid rows survive and the new rules hold.
 * ------------------------------------------------------------------------------------------------------------------- */
describe("Phase 6.1 note-check migration on existing data (real PostgreSQL)", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let client: any;
  const schemas: string[] = [];
  const folders = readdirSync(MIGRATIONS, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  const sqlOf = (folder: string) => readFileSync(path.join(MIGRATIONS, folder, "migration.sql"), "utf8");

  before(async () => {
    const { Client } = await import("pg");
    client = new Client({ connectionString: databaseUrl });
    await client.connect();
  });
  after(async () => {
    for (const schema of schemas) await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await client.end();
  });

  async function buildSchema() {
    const schema = `p61_${randomBytes(5).toString("hex")}`;
    schemas.push(schema);
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    for (const folder of folders.filter((name) => name < NOTE_CHECKS_MIGRATION)) await client.query(sqlOf(folder));
    const user = (await client.query(`INSERT INTO "User" ("email", "updatedAt") VALUES ($1, now()) RETURNING "id"`, [`p61-${randomUUID()}@example.com`])).rows[0].id as string;
    const order = (await client.query(`INSERT INTO "Order" ("userId","shippingAddress","paymentMethod","subtotal","shippingPrice","taxPrice","totalPrice","updatedAt","orderNumber","checkoutKey") VALUES ($1,'{}','ONLINE',10,0,0,10,now(),$2,$3) RETURNING "id"`, [user, `P61-${randomUUID()}`, randomUUID()])).rows[0].id as string;
    const payment = (await client.query(`INSERT INTO "Payment" ("orderId","provider","method","amount","currency","idempotencyKey") VALUES ($1,'PAYMOB','ONLINE',10,'EGP',$2) RETURNING "id"`, [order, randomUUID()])).rows[0].id as string;
    return { schema, user, payment };
  }
  const insertCase = (extra: string, values: unknown[], key = randomUUID()) =>
    client.query(`INSERT INTO "PaymentReconciliationCase" ("dedupeKey","provider","reason","eventType","providerEventId","updatedAt"${extra ? `, ${extra.split("=")[0]}` : ""}) VALUES ($1,'PAYMOB','UNKNOWN_PAYMENT','TRANSACTION',$2,now()${extra ? `, ${extra.split("=")[1]}` : ""})`, [key, `transaction:${key}`, ...values]);

  it("keeps every valid existing row byte-for-byte and enforces the new rules afterwards", async () => {
    const { user, payment } = await buildSchema();
    const make = (status: string, note: string | null, link: string | null = null) => client.query(
      `INSERT INTO "PaymentReconciliationCase" ("dedupeKey","provider","reason","eventType","providerEventId","updatedAt","status","resolvedAt","resolvedById","resolutionNote","paymentId","linkedManually","linkedById","linkedAt","linkNote") VALUES ($1,'PAYMOB','UNKNOWN_PAYMENT','TRANSACTION',$2,now(),$3::"ReconciliationCaseStatus",$4,$5,$6,$7,$8,$9,$10,$11)`,
      [randomUUID(), `transaction:${randomUUID()}`, status, ["RESOLVED", "DISMISSED"].includes(status) ? new Date() : null, ["RESOLVED", "DISMISSED"].includes(status) ? user : null, note, link !== null ? payment : null, link !== null, link !== null ? user : null, link !== null ? new Date() : null, link]);
    await make("OPEN", null);
    await make("RESOLVED", "Verified and settled in the dashboard.");
    await make("DISMISSED", "No refund exists at the provider.");
    await make("RESOLVED", "Linked and settled.", "Matched on amount and order.");
    await make("OPEN", null, "Linked by hand, still open.");
    const snapshot = async () => JSON.stringify((await client.query(`SELECT * FROM "PaymentReconciliationCase" ORDER BY "dedupeKey"`)).rows);
    const before = await snapshot();

    await client.query(sqlOf(NOTE_CHECKS_MIGRATION));
    assert.equal(await snapshot(), before, "no existing valid row is changed or removed");

    // The new rules are in force on the migrated database.
    await assert.rejects(make("RESOLVED", null), /resolution_check/);
    await assert.rejects(make("DISMISSED", "   "), /resolution_check/);
    await assert.rejects(make("OPEN", null, ""), /manual_link_check/);
    await assert.rejects(make("OPEN", null, "   "), /manual_link_check/);
    await assert.rejects(make("RESOLVED", "\n\t "), /resolution_check/);
    await assert.rejects(make("OPEN", null, "\t\n"), /manual_link_check/);
    await make("RESOLVED", "A proper note.");
    await make("OPEN", null, "A proper link note.");
    // The refund record's text rules are tightened by the same migration.
    const refund = (reason: string, reference: string | null) => client.query(`INSERT INTO "PaymentRefundRecord" ("paymentId","provider","amount","currency","providerRefundReference","reason","idempotencyKey","recordedById") VALUES ($1,'PAYMOB',1.00,'EGP',$2,$3,$4,$5)`, [payment, reference, reason, randomUUID(), user]);
    await assert.rejects(refund("\t\n", null), /reason_not_blank_check/);
    await assert.rejects(refund("Verified in the dashboard.", "\t"), /reference_not_blank_check/);
    await refund("Verified in the dashboard.", null);
    // Both constraints exist exactly once under their original names.
    const names = (await client.query(`SELECT conname FROM pg_constraint WHERE conrelid = '"PaymentReconciliationCase"'::regclass AND contype = 'c' ORDER BY 1`)).rows.map((r: { conname: string }) => r.conname);
    assert.deepEqual(names, ["PaymentReconciliationCase_amount_currency_check", "PaymentReconciliationCase_manual_link_check", "PaymentReconciliationCase_resolution_check", "PaymentReconciliationCase_review_check"]);
  });

  it("stops with a readable message and changes nothing when a row written by hand already breaks the new rule", async () => {
    const { user } = await buildSchema();
    // The Phase 6 database accepted this row (that is the defect).
    await client.query(`INSERT INTO "PaymentReconciliationCase" ("dedupeKey","provider","reason","eventType","providerEventId","updatedAt","status","resolvedAt","resolvedById","resolutionNote") VALUES ($1,'PAYMOB','UNKNOWN_PAYMENT','TRANSACTION',$2,now(),'RESOLVED',now(),$3,NULL)`, [randomUUID(), `transaction:${randomUUID()}`, user]);
    await assert.rejects(client.query(sqlOf(NOTE_CHECKS_MIGRATION)), /Phase 6\.1: 1 closed case\(s\) without a resolution note and 0 manual link\(s\)/);
    // Nothing was altered: the Phase 6 constraint is still the one in place (it still accepts the NULL note).
    await insertCase("", []).catch(() => undefined);
    await client.query(`INSERT INTO "PaymentReconciliationCase" ("dedupeKey","provider","reason","eventType","providerEventId","updatedAt","status","resolvedAt","resolvedById","resolutionNote") VALUES ($1,'PAYMOB','UNKNOWN_PAYMENT','TRANSACTION',$2,now(),'RESOLVED',now(),$3,NULL)`, [randomUUID(), `transaction:${randomUUID()}`, user]);
  });
});
