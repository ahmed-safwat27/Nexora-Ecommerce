import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { RefundRecordingPanel } from "@/components/admin/reconciliation-forms";
import { requireAdminPage } from "@/lib/admin-guard";
import { sumRecordedRefundsByPayment } from "@/lib/admin/payment-admin";
import { centsToMoney, moneyToCents } from "@/lib/commerce/money";
import { enumLabel } from "@/lib/enum-labels";
import { formatDateTime, formatMoney } from "@/lib/format";
import { getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";
import { prisma } from "@/lib/prisma";
import { REFUND_ELIGIBLE_STATUSES, remainingRefundableCents } from "@/lib/payments/recorded-refund-amounts";
import { getOpenRefundOperation } from "@/lib/payments/recorded-refunds";

export async function generateMetadata(): Promise<Metadata> { return { title: getTranslations(await getLocale()).payDetailTitle }; }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="grid gap-0.5"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="break-words text-sm">{children}</dd></div>;
}

export default async function PaymentDetailPage({ params }: { params: Promise<{ id: string }> }) {
  // Authorization first, before any payment, order or refund row is read.
  await requireAdminPage();
  await connection();
  const { id } = await params;
  const locale = await getLocale();
  const t = getTranslations(locale);
  if (!UUID.test(id)) notFound();

  const payment = await prisma.payment.findUnique({
    where: { id },
    select: {
      id: true, provider: true, method: true, status: true, amount: true, currency: true, providerPaymentId: true, paidAt: true, createdAt: true,
      order: { select: { id: true, orderNumber: true, status: true } },
      refundRecords: {
        orderBy: { createdAt: "asc" }, take: 100,
        select: { id: true, amount: true, currency: true, providerRefundReference: true, externalRefundedAt: true, reason: true, createdAt: true, recordedBy: { select: { name: true, email: true } } },
      },
      reconciliationCases: { orderBy: { createdAt: "desc" }, take: 50, select: { id: true, reason: true, status: true, createdAt: true } },
    },
  });
  if (!payment) notFound();

  const paymentCents = moneyToCents(payment.amount.toFixed(2));
  const refundedCents = (await sumRecordedRefundsByPayment([payment.id])).get(payment.id) ?? 0;
  const remainingCents = remainingRefundableCents(paymentCents, refundedCents);
  const openOperation = await getOpenRefundOperation(prisma, payment.id);
  const refundable = payment.provider === "PAYMOB" && REFUND_ELIGIBLE_STATUSES.includes(payment.status as (typeof REFUND_ELIGIBLE_STATUSES)[number]) && remainingCents > 0;

  return (
    <section className="grid gap-6">
      <div>
        <Link href="/admin/payments" className="text-sm text-muted-foreground underline-offset-4 hover:underline">{t.payBackToPayments}</Link>
        <h2 className="mt-2 text-2xl font-bold">{t.payDetailTitle}</h2>
      </div>

      <article className="rounded-xl border p-5">
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Fact label={t.payOrder}><bdi dir="ltr">{payment.order.orderNumber}</bdi></Fact>
          <Fact label={t.rcColStatus}>{enumLabel(locale, "paymentStatus", payment.status)}</Fact>
          <Fact label={t.rcFilterProvider}>{enumLabel(locale, "paymentProvider", payment.provider)}</Fact>
          <Fact label={t.payMethod}>{enumLabel(locale, "paymentMethod", payment.method)}</Fact>
          <Fact label={t.rcPaymentAmount}><bdi dir="ltr">{formatMoney(locale, payment.amount.toFixed(2), payment.currency)}</bdi></Fact>
          <Fact label={t.rcRecordedRefunds}><bdi dir="ltr">{formatMoney(locale, centsToMoney(refundedCents), payment.currency)}</bdi></Fact>
          <Fact label={t.rcRemaining}><bdi dir="ltr">{formatMoney(locale, centsToMoney(remainingCents), payment.currency)}</bdi></Fact>
          <Fact label={t.payProviderRef}><bdi dir="ltr">{payment.providerPaymentId ?? "—"}</bdi></Fact>
          <Fact label={t.payPaidAt}>{payment.paidAt ? formatDateTime(locale, payment.paidAt) : "—"}</Fact>
        </dl>
      </article>

      <article className="rounded-xl border p-5" aria-labelledby="refund-records-heading">
        <h3 id="refund-records-heading" className="mb-3 text-lg font-semibold">{t.payRefundHistory}</h3>
        {payment.refundRecords.length === 0 ? <p className="text-sm text-muted-foreground">{t.rcNoRefunds}</p> : (
          <ul className="grid gap-2 text-sm">
            {payment.refundRecords.map((refund) => (
              <li key={refund.id} className="rounded-lg border p-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <strong><bdi dir="ltr">{formatMoney(locale, refund.amount.toFixed(2), refund.currency)}</bdi></strong>
                  <span className="text-xs text-muted-foreground">{formatDateTime(locale, refund.createdAt)} · {t.payRecordedBy} {refund.recordedBy.name || refund.recordedBy.email}</span>
                </div>
                {refund.providerRefundReference ? <div className="text-xs text-muted-foreground"><bdi dir="ltr">{refund.providerRefundReference}</bdi></div> : null}
                <p className="mt-1">{refund.reason}</p>
              </li>
            ))}
          </ul>
        )}
      </article>

      <article className="rounded-xl border p-5" aria-labelledby="related-cases-heading">
        <h3 id="related-cases-heading" className="mb-3 text-lg font-semibold">{t.payRelatedCases}</h3>
        {payment.reconciliationCases.length === 0 ? <p className="text-sm text-muted-foreground">{t.payNoCases}</p> : (
          <ul className="grid gap-2 text-sm">
            {payment.reconciliationCases.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
                <Link href={`/admin/payments/reconciliation/${item.id}`} className="underline-offset-4 hover:underline">{enumLabel(locale, "reconciliationReason", item.reason)}</Link>
                <span className="text-xs text-muted-foreground">{enumLabel(locale, "reconciliationStatus", item.status)} · {formatDateTime(locale, item.createdAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </article>

      <div className="rounded-xl border p-5">
        <RefundRecordingPanel
          paymentId={payment.id} currency={payment.currency} remainingMoney={centsToMoney(remainingCents)}
          operationId={refundable ? openOperation?.id ?? null : null} refundable={refundable}
          unavailableText={remainingCents === 0 && payment.provider === "PAYMOB" && payment.status !== "PENDING" ? t.refundFullyRefunded : t.refundIneligible}
        />
        <p className="mt-3 text-xs text-muted-foreground">{t.payRefundHeld}</p>
      </div>
    </section>
  );
}
