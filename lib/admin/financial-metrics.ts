import { COMMERCE_CURRENCY, moneyToCents } from "@/lib/commerce/money";
import type { PrismaClient } from "@/lib/generated/prisma/client";

/**
 * Dashboard financial metrics (Phase 6). Every definition below is what the dashboard card says, no more.
 *
 * Window: [from, toExclusive), UTC days. `toExclusive` is the start of the day after "today", so a payment taken a moment
 * from now can never be counted and the range has a real upper bound.
 *
 * Money is aggregated PER CURRENCY and never added across currencies. The dashboard shows the store currency (EGP) and
 * lists any other currency separately, instead of silently dropping or summing it.
 *
 *   Gross order value  = Σ Order.totalPrice            of orders created in the window whose status is not CANCELLED.
 *                        This is the value of orders placed. It is NOT money received.
 *   Collected          = Σ Payment.amount              of payments whose status is PAID, PARTIALLY_REFUNDED or REFUNDED
 *                        and whose paidAt is in the window (cohort by collection date; a later refund does not move the
 *                        payment to another day).
 *   Recorded refunds   = Σ PaymentRefundRecord.amount  of the refund records linked to that same set of payments.
 *                        Only administrator-recorded, externally verified refunds count. A REFUND_REPORTED callback or an
 *                        open reconciliation case is never subtracted.
 *   Net collected      = Collected − Recorded refunds. A fully refunded payment nets to 0.
 *   Pending COD        = Σ Payment.amount              of COD payments still PENDING that were created in the window.
 *                        Kept apart from Collected: cash not yet received.
 *   Average order value = Gross order value / number of those orders (integer cents, rounded).
 *
 * There is no product cost, margin or profit anywhere in this module, and none may be added without a cost model.
 */
export const COLLECTED_PAYMENT_STATUSES = ["PAID", "PARTIALLY_REFUNDED", "REFUNDED"] as const;
export const LOW_STOCK_THRESHOLD = 5;

export type MetricsWindow = { from: Date; toExclusive: Date };

export type CurrencyMetrics = {
  currency: string;
  orderCount: number;
  grossOrderCents: number;
  collectedCents: number;
  recordedRefundCents: number;
  netCollectedCents: number;
  pendingCodCents: number;
  averageOrderCents: number;
};

export type FinancialMetrics = {
  window: MetricsWindow;
  storeCurrency: string;
  store: CurrencyMetrics;
  /** Currencies other than the store currency that have data in the window. Reported, never summed into `store`. */
  otherCurrencies: CurrencyMetrics[];
  openReconciliationCases: number;
  pendingPaymentCount: number;
};

export function analyticsWindow(rangeDays: number, now = new Date()): MetricsWindow {
  const toExclusive = new Date(now);
  toExclusive.setUTCDate(toExclusive.getUTCDate() + 1);
  toExclusive.setUTCHours(0, 0, 0, 0);
  const from = new Date(toExclusive);
  from.setUTCDate(from.getUTCDate() - rangeDays);
  return { from, toExclusive };
}

export function netCollectedCents(collectedCents: number, recordedRefundCents: number): number {
  // Refund records are capped at the payment amount by the recording service, so this cannot go negative for real data.
  // Clamp anyway so a corrupted row can never display a negative "collected" figure.
  return Math.max(0, collectedCents - recordedRefundCents);
}

export function averageOrderCents(grossCents: number, orderCount: number): number {
  return orderCount > 0 ? Math.round(grossCents / orderCount) : 0;
}

function cents(value: { toFixed(digits: number): string } | null | undefined): number {
  return value ? moneyToCents(value.toFixed(2)) : 0;
}

function emptyMetrics(currency: string): CurrencyMetrics {
  return { currency, orderCount: 0, grossOrderCents: 0, collectedCents: 0, recordedRefundCents: 0, netCollectedCents: 0, pendingCodCents: 0, averageOrderCents: 0 };
}

type Db = Pick<PrismaClient, "order" | "payment" | "paymentRefundRecord" | "paymentReconciliationCase">;

export async function getFinancialMetrics(db: Db, window: MetricsWindow, storeCurrency: string = COMMERCE_CURRENCY): Promise<FinancialMetrics> {
  const created = { gte: window.from, lt: window.toExclusive };
  const collectedPayments = { status: { in: [...COLLECTED_PAYMENT_STATUSES] }, paidAt: created };

  const [orders, collected, refunds, pendingCod, pendingPayments, openCases] = await Promise.all([
    db.order.groupBy({ by: ["currency"], where: { createdAt: created, status: { not: "CANCELLED" } }, _sum: { totalPrice: true }, _count: { _all: true } }),
    db.payment.groupBy({ by: ["currency"], where: collectedPayments, _sum: { amount: true } }),
    db.paymentRefundRecord.groupBy({ by: ["currency"], where: { payment: collectedPayments }, _sum: { amount: true } }),
    db.payment.groupBy({ by: ["currency"], where: { provider: "COD", status: "PENDING", createdAt: created }, _sum: { amount: true } }),
    db.payment.count({ where: { status: "PENDING", currency: storeCurrency, createdAt: created } }),
    db.paymentReconciliationCase.count({ where: { status: { in: ["OPEN", "UNDER_REVIEW"] } } }),
  ]);

  const byCurrency = new Map<string, CurrencyMetrics>();
  const slot = (currency: string) => { let row = byCurrency.get(currency); if (!row) { row = emptyMetrics(currency); byCurrency.set(currency, row); } return row; };
  for (const row of orders) { const m = slot(row.currency); m.orderCount = row._count._all; m.grossOrderCents = cents(row._sum.totalPrice); }
  for (const row of collected) slot(row.currency).collectedCents = cents(row._sum.amount);
  for (const row of refunds) slot(row.currency).recordedRefundCents = cents(row._sum.amount);
  for (const row of pendingCod) slot(row.currency).pendingCodCents = cents(row._sum.amount);
  for (const m of byCurrency.values()) {
    m.netCollectedCents = netCollectedCents(m.collectedCents, m.recordedRefundCents);
    m.averageOrderCents = averageOrderCents(m.grossOrderCents, m.orderCount);
  }

  const store = byCurrency.get(storeCurrency) ?? emptyMetrics(storeCurrency);
  const otherCurrencies = [...byCurrency.values()].filter((m) => m.currency !== storeCurrency).sort((a, b) => a.currency.localeCompare(b.currency));

  return { window, storeCurrency, store, otherCurrencies, openReconciliationCases: openCases, pendingPaymentCount: pendingPayments };
}
