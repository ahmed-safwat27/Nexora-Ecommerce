import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { CloseCaseForm, LinkCaseForm, RefundRecordingPanel, StartReviewForm } from "@/components/admin/reconciliation-forms";
import { requireAdminPage } from "@/lib/admin-guard";
import { getReconciliationCaseDetail } from "@/lib/admin/reconciliation-admin";
import { centsToMoney } from "@/lib/commerce/money";
import { enumLabel } from "@/lib/enum-labels";
import { formatDateTime, formatMoney } from "@/lib/format";
import { getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";
import { REFUND_ELIGIBLE_STATUSES } from "@/lib/payments/recorded-refund-amounts";
import { getOpenRefundOperation } from "@/lib/payments/recorded-refunds";
import { prisma } from "@/lib/prisma";

export async function generateMetadata(): Promise<Metadata> { return { title: getTranslations(await getLocale()).rcCaseTitle }; }

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="grid gap-0.5"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="break-words text-sm">{children}</dd></div>;
}

export default async function ReconciliationCasePage({ params }: { params: Promise<{ id: string }> }) {
  // Authorization first: the case, its payment and its audit trail are only read for a verified administrator.
  await requireAdminPage();
  await connection();
  const { id } = await params;
  const locale = await getLocale();
  const t = getTranslations(locale);
  const detail = await getReconciliationCaseDetail(id);
  if (!detail) notFound();

  const closed = detail.status === "RESOLVED" || detail.status === "DISMISSED";
  const payment = detail.payment;
  const person = (actor: { name: string | null; email: string } | null) => (actor ? actor.name || actor.email : "—");
  const openOperation = payment ? await getOpenRefundOperation(prisma, payment.id) : null;
  const refundable = Boolean(payment && payment.provider === "PAYMOB" && REFUND_ELIGIBLE_STATUSES.includes(payment.status as (typeof REFUND_ELIGIBLE_STATUSES)[number]) && (detail.remainingCents ?? 0) > 0);

  return (
    <section className="grid gap-6">
      <div>
        <Link href="/admin/payments/reconciliation" className="text-sm text-muted-foreground underline-offset-4 hover:underline">{t.rcBackToCases}</Link>
        <h2 className="mt-2 text-2xl font-bold">{t.rcCaseTitle}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{enumLabel(locale, "reconciliationReason", detail.reason)} · {enumLabel(locale, "reconciliationStatus", detail.status)}</p>
      </div>

      {detail.reason === "REFUND_REPORTED" ? <p role="note" className="rounded-xl border border-amber-500/50 bg-amber-500/10 p-4 text-sm">{t.rcUnverifiedWarning}</p> : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <article className="rounded-xl border p-5" aria-labelledby="facts-heading">
          <h3 id="facts-heading" className="mb-3 text-lg font-semibold">{t.rcFacts}</h3>
          <dl className="grid gap-3 sm:grid-cols-2">
            <Fact label={t.rcFilterProvider}>{enumLabel(locale, "paymentProvider", detail.provider)}</Fact>
            <Fact label={t.rcEventType}>{detail.eventType}</Fact>
            <Fact label={t.rcEventStatus}>{detail.eventStatus ?? "—"}</Fact>
            <Fact label={t.rcColCreated}>{formatDateTime(locale, detail.createdAt)}</Fact>
            <Fact label={t.rcProviderPaymentId}><bdi dir="ltr">{detail.providerPaymentId ?? "—"}</bdi></Fact>
            <Fact label={t.rcProviderEventId}><bdi dir="ltr">{detail.providerEventId}</bdi></Fact>
            <Fact label={t.rcCapturedStatus}>{detail.paymentStatusAtCapture ? enumLabel(locale, "paymentStatus", detail.paymentStatusAtCapture) : "—"}</Fact>
            <Fact label={t.rcReportedAmount}>{detail.signedAmount && detail.currency ? <bdi dir="ltr">{formatMoney(locale, detail.signedAmount.toFixed(2), detail.currency)}</bdi> : "—"}</Fact>
            {detail.linkedManually ? <Fact label={t.rcLinkedManually}>{person(detail.linkedBy)} · {detail.linkedAt ? formatDateTime(locale, detail.linkedAt) : ""}{detail.linkNote ? <span className="block text-muted-foreground">{detail.linkNote}</span> : null}</Fact> : null}
            {detail.reviewedBy ? <Fact label={t.rcReviewedBy}>{person(detail.reviewedBy)} · {detail.reviewedAt ? formatDateTime(locale, detail.reviewedAt) : ""}</Fact> : null}
            {detail.resolvedBy ? <Fact label={t.rcResolvedBy}>{person(detail.resolvedBy)} · {detail.resolvedAt ? formatDateTime(locale, detail.resolvedAt) : ""}</Fact> : null}
            {detail.resolutionNote ? <Fact label={t.rcResolutionNote}>{detail.resolutionNote}</Fact> : null}
          </dl>
        </article>

        <article className="rounded-xl border p-5" aria-labelledby="payment-heading">
          <h3 id="payment-heading" className="mb-3 text-lg font-semibold">{t.rcPayment}</h3>
          {payment ? (
            <dl className="grid gap-3 sm:grid-cols-2">
              <Fact label={t.payOrder}><Link href={`/admin/payments/${payment.id}`} className="underline-offset-4 hover:underline"><bdi dir="ltr">{payment.order.orderNumber}</bdi></Link></Fact>
              <Fact label={t.rcColStatus}>{enumLabel(locale, "paymentStatus", payment.status)}</Fact>
              <Fact label={t.rcPaymentAmount}><bdi dir="ltr">{formatMoney(locale, payment.amount.toFixed(2), payment.currency)}</bdi></Fact>
              <Fact label={t.rcRecordedRefunds}><bdi dir="ltr">{formatMoney(locale, centsToMoney(detail.refundedCents), payment.currency)}</bdi></Fact>
              <Fact label={t.rcRemaining}><bdi dir="ltr">{formatMoney(locale, centsToMoney(detail.remainingCents ?? 0), payment.currency)}</bdi></Fact>
              <Fact label={t.payPaidAt}>{payment.paidAt ? formatDateTime(locale, payment.paidAt) : "—"}</Fact>
            </dl>
          ) : <p className="text-sm text-muted-foreground">{t.rcNotLinked}</p>}
        </article>
      </div>

      <article className="rounded-xl border p-5" aria-labelledby="refunds-heading">
        <h3 id="refunds-heading" className="mb-3 text-lg font-semibold">{t.rcRecordedRefunds}</h3>
        {detail.refunds.length === 0 ? <p className="text-sm text-muted-foreground">{t.rcNoRefunds}</p> : (
          <ul className="grid gap-2 text-sm">
            {detail.refunds.map((refund) => (
              <li key={refund.id} className="rounded-lg border p-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <strong><bdi dir="ltr">{formatMoney(locale, refund.amount.toFixed(2), refund.currency)}</bdi></strong>
                  <span className="text-xs text-muted-foreground">{formatDateTime(locale, refund.createdAt)} · {t.payRecordedBy} {person(refund.recordedBy)}</span>
                </div>
                {refund.providerRefundReference ? <div className="text-xs text-muted-foreground"><bdi dir="ltr">{refund.providerRefundReference}</bdi></div> : null}
                <p className="mt-1">{refund.reason}</p>
              </li>
            ))}
          </ul>
        )}
      </article>

      {closed ? <p role="note" className="rounded-xl border p-4 text-sm text-muted-foreground">{t.rcClosedNotice}</p> : null}
      <div className="grid gap-6 lg:grid-cols-2">
        <StartReviewForm caseId={detail.id} status={detail.status} />
        {!closed && !payment ? <div className="rounded-xl border p-5"><LinkCaseForm caseId={detail.id} /></div> : null}
        {!closed && payment ? (
          <div className="rounded-xl border p-5">
            <RefundRecordingPanel
              paymentId={payment.id} caseId={detail.id} currency={payment.currency} remainingMoney={centsToMoney(detail.remainingCents ?? 0)}
              operationId={refundable ? openOperation?.id ?? null : null} refundable={refundable}
              unavailableText={(detail.remainingCents ?? 0) === 0 && payment.status !== "PENDING" ? t.refundFullyRefunded : t.refundIneligible}
            />
          </div>
        ) : null}
        <CloseCaseForm caseId={detail.id} closed={closed} />
      </div>

      <article className="rounded-xl border p-5" aria-labelledby="audit-heading">
        <h3 id="audit-heading" className="mb-3 text-lg font-semibold">{t.rcAuditTrail}</h3>
        {detail.audit.length === 0 ? <p className="text-sm text-muted-foreground">{t.rcNoAudit}</p> : (
          <ol className="grid gap-2 text-sm">
            {detail.audit.map((event) => (
              <li key={event.id} className="flex flex-wrap justify-between gap-2 rounded-lg border p-3">
                <span><bdi dir="ltr">{event.action}</bdi> · {person(event.actor)}</span>
                <span className="text-xs text-muted-foreground">{formatDateTime(locale, event.createdAt)}</span>
              </li>
            ))}
          </ol>
        )}
      </article>
    </section>
  );
}
