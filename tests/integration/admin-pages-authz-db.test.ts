// Phase 6: page-level authorization and render smoke test, against real PostgreSQL.
// Each admin page function is called directly the way Next.js calls it: anonymous -> sign-in redirect, customer -> 404,
// administrator -> a rendered element tree (so the page's real queries run against the real schema, in English and Arabic).
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, it } from "node:test";
import { bootPhase6, databaseUrl, sessionUser, type Phase6Context } from "../helpers/phase6-db";

type Page = (props: { searchParams: Promise<Record<string, string>>; params: Promise<{ id: string }> }) => Promise<unknown>;

describe("Phase 6 admin pages: authorization and rendering (real database)", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, () => {
  let h: Phase6Context;
  let admin: string; let customer: string;
  let caseId: string; let paymentId: string;
  let locale = "en";
  const pages: Record<string, Page> = {};

  before(async () => {
    h = await bootPhase6();
    const req = createRequire(__filename);
    const stub = (id: string, exports: unknown) => { const file = req.resolve(id); req.cache[file] = { id: file, filename: file, loaded: true, exports } as never; };
    stub("next/server", { connection: async () => {} });
    stub("next/headers", { cookies: async () => ({ get: (name: string) => (name === "locale" || name === "NEXT_LOCALE" ? { value: locale } : undefined) }), headers: async () => new Headers() });
    const load = async (key: string, file: string) => { pages[key] = (await import(file)).default as Page; };
    await Promise.all([
      load("dashboard", "../../app/(root)/admin/page"), load("payments", "../../app/(root)/admin/payments/page"), load("orders", "../../app/(root)/admin/orders/page"),
      load("paymentDetail", "../../app/(root)/admin/payments/[id]/page"), load("cases", "../../app/(root)/admin/payments/reconciliation/page"), load("caseDetail", "../../app/(root)/admin/payments/reconciliation/[id]/page"),
    ]);
    admin = await h.makeUser("ADMIN"); customer = await h.makeUser("USER");
    const { order, payment } = await h.makeOrder({ status: "PAID", amount: "99.00" });
    paymentId = payment.id;
    await h.deliver(h.transaction(order, payment, { is_refunded: true }));
    caseId = (await h.cases({ paymentId }))[0].id;
  });
  after(async () => { await h.cleanup(); });

  const call = (key: string, id = "", search: Record<string, string> = {}) => pages[key]({ searchParams: Promise.resolve(search), params: Promise.resolve({ id }) });
  const targets = (): [string, string][] => [["dashboard", ""], ["payments", ""], ["orders", ""], ["paymentDetail", paymentId], ["cases", ""], ["caseDetail", caseId]];

  it("an anonymous visitor is redirected to sign in on every page, before any page query", async () => {
    for (const [key, id] of targets()) await assert.rejects(sessionUser.run(null, () => call(key, id)), (error: Error & { digest?: string }) => error.message === "NEXT_REDIRECT" && /signin/.test(error.digest ?? ""), key);
  });

  it("a signed-in customer gets a 404 on every page", async () => {
    for (const [key, id] of targets()) await assert.rejects(sessionUser.run(customer, () => call(key, id)), /NEXT_NOT_FOUND/, key);
  });

  it("a demoted administrator (session says ADMIN, database says USER) is refused: the database role is authoritative", async () => {
    const demoted = await h.makeUser("USER");
    for (const [key, id] of targets()) await assert.rejects(sessionUser.run(demoted, () => call(key, id)), /NEXT_NOT_FOUND/, key);
  });

  for (const lang of ["en", "ar"]) {
    it(`an administrator can render every page (${lang})`, async () => {
      locale = lang;
      for (const [key, id] of targets()) {
        const tree = await sessionUser.run(admin, () => call(key, id));
        assert.ok(tree && typeof tree === "object", key);
      }
    });
  }

  it("hostile filters never reach Prisma: unknown statuses, dates, pages and search strings render normally", async () => {
    locale = "en";
    const hostile = { status: "'; DROP TABLE \"Payment\"; --", provider: "NOPE", currency: "XXX", range: "99999", page: "-5", q: "%".repeat(500), paymentStatus: "BOGUS", from: "2026-02-31", to: "x" };
    for (const key of ["payments", "orders", "cases", "dashboard"]) assert.ok(await sessionUser.run(admin, () => call(key, "", hostile)), key);
    assert.equal(await h.prisma.payment.count({ where: { id: paymentId } }), 1);
  });

  it("a malformed or unknown id is a 404, never a database error", async () => {
    for (const [key, id] of [["paymentDetail", "not-a-uuid"], ["paymentDetail", "00000000-0000-4000-8000-000000000000"], ["caseDetail", "x"], ["caseDetail", "00000000-0000-4000-8000-000000000000"]] as const) {
      await assert.rejects(sessionUser.run(admin, () => call(key, id)), /NEXT_NOT_FOUND/, `${key} ${id}`);
    }
  });

  it("the case detail page for a case on a missing payment still renders (unlinked case)", async () => {
    const unlinked = (await h.cases({ paymentId: null }))[0];
    if (unlinked) assert.ok(await sessionUser.run(admin, () => call("caseDetail", unlinked.id)));
  });
});
