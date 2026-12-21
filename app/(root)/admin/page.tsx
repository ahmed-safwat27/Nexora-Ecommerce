import type { Metadata } from "next";
import { connection } from "next/server";
import ProductPrice from "@/components/shared/product/product-price";
import { parseAnalyticsRange } from "@/lib/admin/analytics";
import { analyticsWindow, getFinancialMetrics, LOW_STOCK_THRESHOLD } from "@/lib/admin/financial-metrics";
import Link from "next/link";
import { centsToMoney } from "@/lib/commerce/money";
import { prisma } from "@/lib/prisma";
import { formatCount, getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";
import { enumLabel } from "@/lib/enum-labels";
import { formatMoney, formatNumber } from "@/lib/format";
import { requireAdminPage } from "@/lib/admin-guard";
export async function generateMetadata(): Promise<Metadata> { return { title: getTranslations(await getLocale()).adminDashboardTitle }; }
export default async function AdminDashboardPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // Authorization first: no business metric is computed for a visitor who is not an administrator.
  await requireAdminPage();
  await connection();
  const locale = await getLocale();
  const t = getTranslations(locale);
  const params = await searchParams;
  const range = parseAnalyticsRange(typeof params.range === "string" ? params.range : undefined);
  const window = analyticsWindow(range);
  const created = { gte: window.from, lt: window.toExclusive };
  const orderWhere = { createdAt: created, status: { not: "CANCELLED" as const }, currency: "EGP" };

  // Money figures come from lib/admin/financial-metrics.ts (definitions are documented there and in docs/admin-core.md).
  const [metrics, products, customers, lowStock, outOfStock, recentOrders, topProducts, topCategories, paymentBreakdown] = await Promise.all([
    getFinancialMetrics(prisma, window),
    prisma.product.count({ where: { status: "ACTIVE" } }),
    prisma.user.count({ where: { createdAt: created, role: "USER" } }),
    prisma.productVariant.count({ where: { status: "ACTIVE", stock: { gt: 0, lte: LOW_STOCK_THRESHOLD } } }),
    prisma.productVariant.count({ where: { status: "ACTIVE", stock: 0 } }),
    prisma.order.findMany({ orderBy: { createdAt: "desc" }, take: 5, select: { id: true, orderNumber: true, status: true, totalPrice: true, currency: true, createdAt: true, user: { select: { email: true } } } }),
    prisma.orderItem.groupBy({ by: ["productId", "productName"], where: { order: orderWhere }, _sum: { quantity: true, lineTotal: true }, orderBy: { _sum: { quantity: "desc" } }, take: 5 }),
    prisma.orderItem.groupBy({ by: ["categoryId", "categoryName"], where: { order: orderWhere }, _sum: { quantity: true, lineTotal: true }, orderBy: { _sum: { quantity: "desc" } }, take: 5 }),
    prisma.payment.groupBy({ by: ["provider", "status"], where: { createdAt: created, currency: "EGP" }, _count: { _all: true } }),
  ]);
  const store = metrics.store;
  const price = (cents: number, currency = metrics.storeCurrency) => <ProductPrice locale={locale} value={centsToMoney(cents)} currency={currency} />;
  const cards = [
    { label: t.grossOrderValue, value: price(store.grossOrderCents) },
    { label: t.collectedRevenue, value: price(store.collectedCents) },
    { label: t.dashRecordedRefunds, value: price(store.recordedRefundCents) },
    { label: t.dashNetCollected, value: price(store.netCollectedCents) },
    { label: t.pendingCodValue, value: price(store.pendingCodCents) },
    { label: t.footerOrders, value: formatNumber(locale, store.orderCount) },
    { label: t.averageOrderValue, value: price(store.averageOrderCents) },
    { label: t.newCustomers, value: formatNumber(locale, customers) },
    { label: t.activeProducts, value: formatNumber(locale, products), current: true },
    { label: t.pendingPayments, value: formatNumber(locale, metrics.pendingPaymentCount) },
    { label: t.lowOutOfStock, value: `${formatNumber(locale, lowStock)} / ${formatNumber(locale, outOfStock)}`, current: true },
  ];
  const openCases = metrics.openReconciliationCases;
  const period = range === 1 ? t.todayLower : formatCount(locale, "days", range);

  return (
    <section>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div><h2 className="text-2xl font-bold">{t.operationsDashboard}</h2><p className="mt-1 text-sm text-muted-foreground">{t.dashboardIntro}</p></div>
        <form><select name="range" defaultValue={range} className="h-10 rounded-md border bg-background px-3" aria-label={t.analyticsTimeframe}>{[1, 7, 30, 90].map((days) => <option key={days} value={days}>{days === 1 ? t.todayCapital : formatCount(locale, "days", days)}</option>)}</select><button className="ms-2 h-10 rounded-md bg-primary px-4 text-primary-foreground">{t.apply}</button></form>
      </div>

      <Link href="/admin/payments/reconciliation" className={`mt-6 flex flex-wrap items-center justify-between gap-2 rounded-xl border p-4 ${openCases > 0 ? "border-amber-500/60 bg-amber-500/10" : "bg-card"}`}>
        <span className="font-semibold">{t.dashOpenCases}</span>
        <span className="text-2xl font-bold">{formatNumber(locale, openCases)}</span>
      </Link>

      <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {cards.map((card) => <article key={card.label} className="rounded-xl border bg-card p-5"><p className="text-2xl font-bold">{card.value}</p><p className="text-sm text-muted-foreground">{card.label}{"current" in card && card.current ? "" : ` · ${period}`}</p></article>)}
      </div>
      <p className="mt-3 text-xs text-muted-foreground">{t.dashFormulaNote}</p>

      {metrics.otherCurrencies.length > 0 ? (
        <section className="mt-4 rounded-xl border border-dashed p-4" aria-label={t.dashOtherCurrencies}>
          <h3 className="text-sm font-semibold">{t.dashOtherCurrencies}</h3>
          <ul className="mt-2 grid gap-1 text-sm">
            {metrics.otherCurrencies.map((other) => (
              <li key={other.currency} className="flex flex-wrap justify-between gap-2">
                <span dir="ltr">{other.currency}</span>
                <span>{t.collectedRevenue}: <bdi dir="ltr">{formatMoney(locale, centsToMoney(other.collectedCents), other.currency)}</bdi> · {t.dashNetCollected}: <bdi dir="ltr">{formatMoney(locale, centsToMoney(other.netCollectedCents), other.currency)}</bdi></span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <div className="mt-8 grid gap-6 xl:grid-cols-2">
        <section className="rounded-xl border bg-card p-5"><h3 className="font-semibold">{t.topProductsByUnits}</h3><ol className="mt-4 space-y-2">{topProducts.map((item) => <li key={item.productId} className="flex justify-between"><span>{item.productName}</span><span>{formatCount(locale, "units", item._sum.quantity ?? 0)}</span></li>)}</ol></section>
        <section className="rounded-xl border bg-card p-5"><h3 className="font-semibold">{t.topCategoriesByUnits}</h3><ol className="mt-4 space-y-2">{topCategories.map((item) => <li key={item.categoryId} className="flex justify-between"><span>{item.categoryName}</span><span>{formatCount(locale, "units", item._sum.quantity ?? 0)}</span></li>)}</ol></section>
        <section className="rounded-xl border bg-card p-5"><h3 className="font-semibold">{t.paymentBreakdown}</h3><ul className="mt-4 space-y-2">{paymentBreakdown.map((item) => <li key={`${item.provider}-${item.status}`} className="flex justify-between"><span>{enumLabel(locale, "paymentProvider", item.provider)} · {enumLabel(locale, "paymentStatus", item.status)}</span><span>{formatNumber(locale, item._count._all)}</span></li>)}</ul></section>
        <section className="rounded-xl border bg-card p-5"><h3 className="font-semibold">{t.recentOrders}</h3><ul className="mt-4 space-y-2">{recentOrders.map((order) => <li key={order.id} className="flex flex-wrap justify-between gap-2"><span>{order.orderNumber} · {order.user.email}</span><span>{enumLabel(locale, "orderStatus", order.status)} · <ProductPrice locale={locale} value={order.totalPrice.toString()} currency={order.currency} /></span></li>)}</ul></section>
      </div>
    </section>
  );
}
