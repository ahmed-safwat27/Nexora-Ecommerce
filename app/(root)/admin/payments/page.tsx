import type { Metadata } from "next";
import { connection } from "next/server";
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { analyticsStart, parseAnalyticsRange } from "@/lib/admin/analytics";
import { buildQuery, clampPage, pageCount, parseEnumParam, parsePageParam, parseSearchParam, ADMIN_PAGE_SIZE, type SearchParams } from "@/lib/admin/filters";
import { sumRecordedRefundsByPayment } from "@/lib/admin/payment-admin";
import { countOpenReconciliationCases } from "@/lib/admin/reconciliation-admin";
import { centsToMoney, moneyToCents } from "@/lib/commerce/money";
import { enumLabel } from "@/lib/enum-labels";
import { formatDate, formatMoney, formatNumber } from "@/lib/format";
import { formatCount, formatMessage, getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";
import { PAYMENT_STATUSES } from "@/lib/order-utils";
import { prisma } from "@/lib/prisma";
import { remainingRefundableCents } from "@/lib/payments/recorded-refund-amounts";
import { requireAdminPage } from "@/lib/admin-guard";
import type { Prisma } from "@/lib/generated/prisma/client";

export async function generateMetadata(): Promise<Metadata> { return { title: getTranslations(await getLocale()).adminNavPayments }; }

const PROVIDERS = ["COD", "PAYMOB"] as const;
const CURRENCIES = ["EGP", "USD", "EUR"] as const;

export default async function PaymentsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  // Authorization first: no payment row is read for a visitor who is not an administrator.
  await requireAdminPage();
  await connection();
  const locale = await getLocale();
  const t = getTranslations(locale);
  const params = await searchParams;

  // Every filter is validated; an unknown value is dropped, never passed to Prisma.
  const status = parseEnumParam(params.status, PAYMENT_STATUSES);
  const provider = parseEnumParam(params.provider, PROVIDERS);
  const currency = parseEnumParam(params.currency, CURRENCIES);
  const range = parseAnalyticsRange(typeof params.range === "string" ? params.range : undefined);
  const q = parseSearchParam(params.q);
  const requestedPage = parsePageParam(params.page);

  const where: Prisma.PaymentWhereInput = {
    createdAt: { gte: analyticsStart(range) },
    ...(status ? { status } : {}),
    ...(provider ? { provider } : {}),
    ...(currency ? { currency } : {}),
    ...(q ? { OR: [{ order: { orderNumber: { contains: q, mode: "insensitive" } } }, { providerPaymentId: { contains: q } }] } : {}),
  };

  const [total, open] = await Promise.all([prisma.payment.count({ where }), countOpenReconciliationCases()]);
  const pages = pageCount(total);
  const page = clampPage(requestedPage, total);
  const payments = await prisma.payment.findMany({
    where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * ADMIN_PAGE_SIZE, take: ADMIN_PAGE_SIZE,
    select: { id: true, provider: true, method: true, status: true, amount: true, currency: true, providerPaymentId: true, createdAt: true, order: { select: { orderNumber: true } } },
  });
  const ids = payments.map((payment) => payment.id);
  const [refunded, reported] = await Promise.all([
    sumRecordedRefundsByPayment(ids),
    ids.length ? prisma.paymentReconciliationCase.findMany({ where: { paymentId: { in: ids }, reason: "REFUND_REPORTED", status: { in: ["OPEN", "UNDER_REVIEW"] } }, select: { paymentId: true } }) : Promise.resolve([]),
  ]);
  const reportedIds = new Set(reported.flatMap((row) => (row.paymentId ? [row.paymentId] : [])));
  const href = (next: number) => `/admin/payments${buildQuery({ status, provider, currency, range, q, page: next > 1 ? next : undefined })}`;

  return (
    <section>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold">{t.adminNavPayments}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{formatMessage(t.paymentsIntro, { count: formatNumber(locale, total) })}</p>
        </div>
        <Link href="/admin/payments/reconciliation" className={buttonVariants({ variant: open.open + open.underReview > 0 ? "default" : "outline" })}>
          {formatMessage(t.rcOpenCasesLink, { count: formatNumber(locale, open.open + open.underReview) })}
        </Link>
      </div>

      <form className="mt-5 grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-6" role="search">
        <select name="provider" defaultValue={provider ?? ""} aria-label={t.rcFilterProvider} className="h-10 rounded-md border bg-background px-3"><option value="">{t.allProviders}</option>{PROVIDERS.map((value) => <option key={value} value={value}>{enumLabel(locale, "paymentProvider", value)}</option>)}</select>
        <select name="status" defaultValue={status ?? ""} aria-label={t.rcFilterStatus} className="h-10 rounded-md border bg-background px-3"><option value="">{t.allStatuses}</option>{PAYMENT_STATUSES.map((value) => <option key={value} value={value}>{enumLabel(locale, "paymentStatus", value)}</option>)}</select>
        <select name="currency" defaultValue={currency ?? ""} className="h-10 rounded-md border bg-background px-3" aria-label={t.allCurrencies}><option value="">{t.allCurrencies}</option>{CURRENCIES.map((value) => <option key={value}>{value}</option>)}</select>
        <select name="range" defaultValue={range} className="h-10 rounded-md border bg-background px-3" aria-label={t.analyticsTimeframe}>{[1, 7, 30, 90].map((days) => <option key={days} value={days}>{days === 1 ? t.todayCapital : formatCount(locale, "days", days)}</option>)}</select>
        <input name="q" defaultValue={q} maxLength={100} dir="ltr" placeholder={t.paySearchPlaceholder} aria-label={t.paySearchPlaceholder} className="h-10 rounded-md border bg-background px-3" />
        <button className="h-10 rounded-md bg-primary px-4 text-primary-foreground">{t.filterLabel}</button>
      </form>

      <div className="relative mt-6 overflow-x-auto rounded-xl border" tabIndex={0}>
        <table className="w-full min-w-[60rem] text-start text-sm">
          <thead className="bg-muted/50 text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="p-3 text-start">{t.orderLabel}</th>
              <th scope="col" className="p-3 text-start">{t.providerMethod}</th>
              <th scope="col" className="p-3 text-start">{t.statusCol}</th>
              <th scope="col" className="p-3 text-start">{t.amountCol}</th>
              <th scope="col" className="p-3 text-start">{t.payColRefunded}</th>
              <th scope="col" className="p-3 text-start">{t.payColRemaining}</th>
              <th scope="col" className="p-3 text-start">{t.providerReference}</th>
              <th scope="col" className="p-3 text-start">{t.createdCol}</th>
              <th scope="col" className="p-3"><span className="sr-only">{t.payDetails}</span></th>
            </tr>
          </thead>
          <tbody>
            {payments.map((payment) => {
              const amountCents = moneyToCents(payment.amount.toFixed(2));
              const refundedCents = refunded.get(payment.id) ?? 0;
              return (
                <tr key={payment.id} className="border-t align-top">
                  <td className="p-3 font-mono"><bdi dir="ltr">{payment.order.orderNumber}</bdi></td>
                  <td className="p-3">{enumLabel(locale, "paymentProvider", payment.provider)} · {enumLabel(locale, "paymentMethod", payment.method)}</td>
                  <td className="p-3">
                    {enumLabel(locale, "paymentStatus", payment.status)}
                    {reportedIds.has(payment.id) ? <span className="ms-2 rounded bg-amber-500/15 px-1.5 py-0.5 text-xs text-amber-800 dark:text-amber-300">{t.payRefundReportedFlag}</span> : null}
                  </td>
                  <td className="p-3"><bdi dir="ltr">{formatMoney(locale, payment.amount.toFixed(2), payment.currency)}</bdi></td>
                  <td className="p-3"><bdi dir="ltr">{refundedCents > 0 ? formatMoney(locale, centsToMoney(refundedCents), payment.currency) : "—"}</bdi></td>
                  <td className="p-3"><bdi dir="ltr">{refundedCents > 0 ? formatMoney(locale, centsToMoney(remainingRefundableCents(amountCents, refundedCents)), payment.currency) : "—"}</bdi></td>
                  <td className="p-3 font-mono text-xs"><bdi dir="ltr">{payment.providerPaymentId ?? t.notAssigned}</bdi></td>
                  <td className="p-3">{formatDate(locale, payment.createdAt)}</td>
                  <td className="p-3"><Link href={`/admin/payments/${payment.id}`} className={buttonVariants({ variant: "outline", size: "sm" })}>{t.payDetails}</Link></td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {payments.length === 0 ? <p className="p-8 text-center text-muted-foreground">{t.noPaymentsMatch}</p> : null}
      </div>

      <nav className="mt-5 flex items-center justify-between" aria-label={t.paymentPages}>
        <Link className={buttonVariants({ variant: "outline", className: page === 1 ? "pointer-events-none opacity-50" : "" })} href={href(page - 1)} aria-disabled={page === 1}>{t.previous}</Link>
        <span>{formatMessage(t.pageOf, { page: formatNumber(locale, page), total: formatNumber(locale, pages) })}</span>
        <Link className={buttonVariants({ variant: "outline", className: page === pages ? "pointer-events-none opacity-50" : "" })} href={href(page + 1)} aria-disabled={page === pages}>{t.next}</Link>
      </nav>
    </section>
  );
}
