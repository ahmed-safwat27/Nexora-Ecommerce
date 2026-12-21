import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { buttonVariants } from "@/components/ui/button";
import { requireAdminPage } from "@/lib/admin-guard";
import { buildQuery, pageCount, type SearchParams } from "@/lib/admin/filters";
import { listReconciliationCases, parseCaseFilters } from "@/lib/admin/reconciliation-admin";
import { centsToMoney } from "@/lib/commerce/money";
import { enumLabel } from "@/lib/enum-labels";
import { formatDateTime, formatMoney, formatNumber } from "@/lib/format";
import { getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";
import { RECONCILIATION_CASE_STATUSES, RECONCILIATION_PROVIDERS, RECONCILIATION_REASONS } from "@/lib/validators";

export async function generateMetadata(): Promise<Metadata> { return { title: getTranslations(await getLocale()).rcTitle }; }

export default async function ReconciliationListPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  // Authorization first: nothing below may run (or be streamed) for a visitor who is not an administrator.
  await requireAdminPage();
  await connection();
  const locale = await getLocale();
  const t = getTranslations(locale);
  const filters = parseCaseFilters(await searchParams);
  const result = await listReconciliationCases(filters);
  const pages = pageCount(result.total);
  const dateInput = (date?: Date) => (date ? date.toISOString().slice(0, 10) : "");
  const toInclusive = filters.toExclusive ? new Date(filters.toExclusive.getTime() - 86_400_000) : undefined;
  const base = { status: filters.status === "ACTIVE" ? undefined : filters.status, reason: filters.reason, provider: filters.provider, from: dateInput(filters.from), to: dateInput(toInclusive), q: filters.q };
  const href = (page: number) => `/admin/payments/reconciliation${buildQuery({ ...base, page: page > 1 ? page : undefined })}`;

  return (
    <section>
      <Link href="/admin/payments" className="text-sm text-muted-foreground underline-offset-4 hover:underline">{t.payBackToPayments}</Link>
      <h2 className="mt-2 text-2xl font-bold">{t.rcTitle}</h2>
      <p className="mt-1 max-w-3xl text-sm text-muted-foreground">{t.rcIntro}</p>

      <form className="mt-5 grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-6" role="search">
        <select name="status" defaultValue={filters.status} aria-label={t.rcFilterStatus} className="h-10 rounded-md border bg-background px-3">
          <option value="ACTIVE">{t.rcStatusActive}</option>
          <option value="ALL">{t.rcStatusAll}</option>
          {RECONCILIATION_CASE_STATUSES.map((value) => <option key={value} value={value}>{enumLabel(locale, "reconciliationStatus", value)}</option>)}
        </select>
        <select name="reason" defaultValue={filters.reason ?? ""} aria-label={t.rcFilterReason} className="h-10 rounded-md border bg-background px-3">
          <option value="">{t.rcAllReasons}</option>
          {RECONCILIATION_REASONS.map((value) => <option key={value} value={value}>{enumLabel(locale, "reconciliationReason", value)}</option>)}
        </select>
        <select name="provider" defaultValue={filters.provider ?? ""} aria-label={t.rcFilterProvider} className="h-10 rounded-md border bg-background px-3">
          <option value="">{t.allProviders}</option>
          {RECONCILIATION_PROVIDERS.map((value) => <option key={value} value={value}>{enumLabel(locale, "paymentProvider", value)}</option>)}
        </select>
        <input type="date" name="from" defaultValue={dateInput(filters.from)} aria-label={t.rcFilterFrom} className="h-10 rounded-md border bg-background px-3" />
        <input type="date" name="to" defaultValue={dateInput(toInclusive)} aria-label={t.rcFilterTo} className="h-10 rounded-md border bg-background px-3" />
        <div className="flex gap-2">
          <input name="q" defaultValue={filters.q} maxLength={100} dir="ltr" placeholder={t.rcSearchPlaceholder} aria-label={t.rcSearchPlaceholder} className="h-10 min-w-0 flex-1 rounded-md border bg-background px-3" />
          <button className="h-10 rounded-md bg-primary px-4 text-primary-foreground">{t.apply}</button>
        </div>
      </form>

      <p className="mt-4 text-sm text-muted-foreground" aria-live="polite">{formatNumber(locale, result.total)}</p>

      {result.items.length === 0 ? (
        <p className="mt-6 rounded-xl border p-6 text-center text-muted-foreground">{t.rcNoCases}</p>
      ) : (
        <div className="relative mt-3 overflow-x-auto rounded-xl border" tabIndex={0}>
          <table className="w-full min-w-[56rem] text-start text-sm">
            <thead className="bg-muted/50 text-xs uppercase text-muted-foreground">
              <tr>
                <th scope="col" className="p-3 text-start">{t.rcColReason}</th>
                <th scope="col" className="p-3 text-start">{t.rcColStatus}</th>
                <th scope="col" className="p-3 text-start">{t.rcColPayment}</th>
                <th scope="col" className="p-3 text-start">{t.rcColReported}</th>
                <th scope="col" className="p-3 text-start">{t.rcColRecorded}</th>
                <th scope="col" className="p-3 text-start">{t.rcColRemaining}</th>
                <th scope="col" className="p-3 text-start">{t.rcColCreated}</th>
                <th scope="col" className="p-3"><span className="sr-only">{t.rcReview}</span></th>
              </tr>
            </thead>
            <tbody>
              {result.items.map((item) => (
                <tr key={item.id} className="border-t align-top">
                  <td className="p-3 font-medium">{enumLabel(locale, "reconciliationReason", item.reason)}</td>
                  <td className="p-3">{enumLabel(locale, "reconciliationStatus", item.status)}</td>
                  <td className="p-3">
                    {item.payment ? (
                      <div className="grid gap-0.5">
                        <Link href={`/admin/payments/${item.payment.id}`} className="underline-offset-4 hover:underline"><bdi dir="ltr">{item.payment.order.orderNumber}</bdi></Link>
                        <span className="text-xs text-muted-foreground">{enumLabel(locale, "paymentStatus", item.payment.status)}</span>
                      </div>
                    ) : <span className="text-muted-foreground">{t.rcNotLinked}</span>}
                  </td>
                  <td className="p-3">{item.signedAmount && item.currency ? <bdi dir="ltr">{formatMoney(locale, item.signedAmount.toFixed(2), item.currency)}</bdi> : "—"}</td>
                  <td className="p-3">{item.refundedCents !== null && item.payment ? <bdi dir="ltr">{formatMoney(locale, centsToMoney(item.refundedCents), item.payment.currency)}</bdi> : "—"}</td>
                  <td className="p-3">{item.remainingCents !== null && item.payment ? <bdi dir="ltr">{formatMoney(locale, centsToMoney(item.remainingCents), item.payment.currency)}</bdi> : "—"}</td>
                  <td className="p-3 whitespace-nowrap">{formatDateTime(locale, item.createdAt)}</td>
                  <td className="p-3"><Link href={`/admin/payments/reconciliation/${item.id}`} className={buttonVariants({ variant: "outline", size: "sm" })}>{t.rcReview}</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {pages > 1 ? (
        <nav className="mt-4 flex items-center justify-between gap-3" aria-label={t.rcTitle}>
          {result.page > 1 ? <Link href={href(result.page - 1)} className={buttonVariants({ variant: "outline" })}>{t.previous}</Link> : <span />}
          <span className="text-sm text-muted-foreground">{formatNumber(locale, result.page)} / {formatNumber(locale, pages)}</span>
          {result.page < pages ? <Link href={href(result.page + 1)} className={buttonVariants({ variant: "outline" })}>{t.next}</Link> : <span />}
        </nav>
      ) : null}
    </section>
  );
}
