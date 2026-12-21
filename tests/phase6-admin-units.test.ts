// Phase 6 pure-function tests (no database): refund arithmetic, admin filter parsing, audit metadata hygiene, case filters.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { before, describe, it } from "node:test";
import { buildQuery, clampPage, pageCount, parseDateParam, parseDateRange, parseEnumParam, parsePageParam, parseSearchParam } from "../lib/admin/filters";
import { evaluateRefund, parseRefundAmountCents, remainingRefundableCents, RefundError } from "../lib/payments/recorded-refund-amounts";
import { sanitizeAuditMetadata, ADMIN_AUDIT_ACTIONS } from "../lib/admin/audit";
import { analyticsWindow, averageOrderCents, netCollectedCents } from "../lib/admin/financial-metrics";

const code = (value: () => unknown) => { try { value(); } catch (error) { return error instanceof RefundError ? error.code : "OTHER"; } return "NONE"; };

describe("refund amount parsing and evaluation", () => {
  it("accepts only positive amounts with at most two decimals, in exact cents", () => {
    assert.equal(parseRefundAmountCents("0.30"), 30);
    assert.equal(parseRefundAmountCents("  10 "), 1_000);
    assert.equal(parseRefundAmountCents("0.1") + parseRefundAmountCents("0.2"), 30, "no floating point drift");
    for (const bad of ["", "0", "0.00", "-1", "1.234", "1e3", "abc", "1,5", "١٢", "99999999999", "1.", ".5", "NaN", "Infinity"]) assert.equal(code(() => parseRefundAmountCents(bad)), "INVALID_AMOUNT", bad);
  });

  const base = { amountCents: 2_500, currency: "EGP", paymentCents: 10_000, paymentCurrency: "EGP", refundedCents: 0, paymentStatus: "PAID" };
  it("computes the next status: partial stays PARTIALLY_REFUNDED, the exact remainder becomes REFUNDED", () => {
    assert.deepEqual(evaluateRefund(base), { newTotalCents: 2_500, remainingAfterCents: 7_500, nextStatus: "PARTIALLY_REFUNDED" });
    assert.deepEqual(evaluateRefund({ ...base, amountCents: 7_500, refundedCents: 2_500, paymentStatus: "PARTIALLY_REFUNDED" }), { newTotalCents: 10_000, remainingAfterCents: 0, nextStatus: "REFUNDED" });
    assert.equal(evaluateRefund({ ...base, amountCents: 10_000 }).nextStatus, "REFUNDED");
  });
  it("refuses over-refund by a single cent, a currency mismatch, and every ineligible status", () => {
    assert.equal(code(() => evaluateRefund({ ...base, amountCents: 10_001 })), "OVER_REFUND");
    assert.equal(code(() => evaluateRefund({ ...base, amountCents: 7_501, refundedCents: 2_500, paymentStatus: "PARTIALLY_REFUNDED" })), "OVER_REFUND");
    assert.equal(code(() => evaluateRefund({ ...base, currency: "USD" })), "CURRENCY_MISMATCH");
    for (const status of ["PENDING", "AUTHORIZED", "FAILED", "CANCELLED", "REFUNDED", "UNKNOWN"]) assert.equal(code(() => evaluateRefund({ ...base, paymentStatus: status })), "INELIGIBLE_PAYMENT", status);
    for (const amountCents of [0, -5, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 2]) assert.equal(code(() => evaluateRefund({ ...base, amountCents })), "INVALID_AMOUNT", String(amountCents));
  });
  it("remaining refundable is never negative", () => {
    assert.equal(remainingRefundableCents(10_000, 2_500), 7_500);
    assert.equal(remainingRefundableCents(10_000, 10_000), 0);
    assert.equal(remainingRefundableCents(10_000, 12_000), 0);
  });
});

describe("admin list filters are validated, never cast", () => {
  it("pages are bounded positive integers", () => {
    for (const bad of [undefined, "", "0", "-3", "1.5", "abc", "1e3", ["2"], "9999999999"]) assert.ok(parsePageParam(bad) >= 1 && parsePageParam(bad) <= 10_000, String(bad));
    assert.equal(parsePageParam("7"), 7);
    assert.equal(parsePageParam("0"), 1);
    assert.equal(parsePageParam("999999"), 10_000);
  });
  it("enum parameters accept only listed values", () => {
    assert.equal(parseEnumParam("PAID", ["PAID", "PENDING"] as const), "PAID");
    for (const bad of ["paid", "PAID ", "__proto__", "constructor", ["PAID"], undefined, 5]) assert.equal(parseEnumParam(bad, ["PAID", "PENDING"] as const), undefined, String(bad));
  });
  it("search text is trimmed, stripped of control characters and bounded", () => {
    assert.equal(parseSearchParam("  abc\u0000\n"), "abc");
    assert.equal(parseSearchParam("x".repeat(500)).length, 100);
    assert.equal(parseSearchParam(["a"]), "");
  });
  it("dates are strict UTC calendar days within a sane range", () => {
    assert.equal(parseDateParam("2026-12-31")?.toISOString(), "2026-12-31T00:00:00.000Z");
    for (const bad of ["2026-02-31", "2026-13-01", "26-01-01", "2026-1-1", "1999-12-31", "2101-01-01", "2026-12-31T00:00:00Z", "", undefined, 20261231]) assert.equal(parseDateParam(bad), undefined, String(bad));
  });
  it("a range is inclusive of the end day, and a reversed range is discarded", () => {
    const r = parseDateRange("2026-12-01", "2026-12-03");
    assert.equal(r.from?.toISOString(), "2026-12-01T00:00:00.000Z");
    assert.equal(r.toExclusive?.toISOString(), "2026-12-04T00:00:00.000Z");
    assert.deepEqual(parseDateRange("2026-12-05", "2026-12-01"), {});
    assert.deepEqual(parseDateRange("garbage", undefined), { from: undefined, toExclusive: undefined });
  });
  it("pagination arithmetic and query building", () => {
    assert.equal(pageCount(0), 1); assert.equal(pageCount(25), 1); assert.equal(pageCount(26), 2);
    assert.equal(clampPage(99, 26), 2); assert.equal(clampPage(1, 0), 1);
    assert.equal(buildQuery({ a: "x y", b: undefined, c: 2 }), "?a=x+y&c=2");
    assert.equal(buildQuery({}), "");
  });
});

describe("audit metadata hygiene", () => {
  it("drops secrets, payloads, addresses and contact details, and truncates long values", () => {
    const clean = sanitizeAuditMetadata({ slug: "a", hmacSecret: "x", apiToken: "x", password: "x", rawBody: "x", callbackBody: "x", shippingAddress: "x", phone: "1", email: "e@x.y", cardNumber: "4", amount: "10.00", n: 3, flag: true, gone: undefined, long: "y".repeat(900) });
    assert.deepEqual(Object.keys(clean ?? {}).sort(), ["amount", "flag", "long", "n", "slug"]);
    assert.ok((clean!.long as string).length <= 501);
    assert.equal(sanitizeAuditMetadata({ secret: "x" }), undefined);
    assert.equal(sanitizeAuditMetadata(undefined), undefined);
  });
  it("lists every Phase 6 audited action exactly once", () => {
    assert.equal(new Set(ADMIN_AUDIT_ACTIONS).size, ADMIN_AUDIT_ACTIONS.length);
    for (const action of ["product.created", "category.created", "payment.refund_recorded", "payment.status_changed_by_refund", "reconciliation.case_status_changed", "reconciliation.case_linked"]) assert.ok((ADMIN_AUDIT_ACTIONS as readonly string[]).includes(action), action);
  });
});

describe("dashboard arithmetic helpers", () => {
  it("net collected is clamped at zero and the average rounds to a cent", () => {
    assert.equal(netCollectedCents(100, 40), 60); assert.equal(netCollectedCents(100, 100), 0); assert.equal(netCollectedCents(100, 500), 0);
    assert.equal(averageOrderCents(1_001, 2), 501); assert.equal(averageOrderCents(0, 0), 0);
  });
  it("the analytics window is UTC-day aligned with a real upper bound", () => {
    const w = analyticsWindow(30, new Date("2026-12-14T23:59:59.999Z"));
    assert.equal(w.toExclusive.toISOString(), "2026-12-15T00:00:00.000Z");
    assert.equal(w.from.toISOString(), "2026-11-15T00:00:00.000Z");
  });
});

describe("case filters", () => {
  let parseCaseFilters: typeof import("../lib/admin/reconciliation-admin").parseCaseFilters;
  before(async () => {
    Object.assign(process.env, { DATABASE_URL: process.env.DATABASE_URL ?? "postgresql://nobody:nothing@127.0.0.1:1/never" });
    const req = createRequire(__filename);
    req.cache[req.resolve("server-only")] = { id: "server-only", filename: req.resolve("server-only"), loaded: true, exports: {} } as never;
    ({ parseCaseFilters } = await import("../lib/admin/reconciliation-admin"));
  });
  it("defaults to open and in-review cases; ALL widens; unknown values are dropped", () => {
    assert.equal(parseCaseFilters({}).status, "ACTIVE");
    assert.equal(parseCaseFilters({ status: "ALL" }).status, "ALL");
    assert.equal(parseCaseFilters({ status: "RESOLVED" }).status, "RESOLVED");
    const hostile = parseCaseFilters({ status: "x'; DROP TABLE", reason: "nope", provider: "STRIPE2", from: "31/12/2026", q: "a".repeat(300), page: "-1" });
    assert.equal(hostile.status, "ACTIVE"); assert.equal(hostile.reason, undefined); assert.equal(hostile.provider, undefined);
    assert.equal(hostile.from, undefined); assert.equal(hostile.q?.length, 100); assert.equal(hostile.page, 1);
  });
});
