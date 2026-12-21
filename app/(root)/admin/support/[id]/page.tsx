import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import { SupportStatusActions } from "@/components/support/support-status-actions";
import { SupportStatusBadge } from "@/components/support/support-status-badge";
import { SupportThread } from "@/components/support/support-thread";
import { markAdminSupportReadAction, sendAdminSupportReplyAction } from "@/lib/actions/support.actions";
import { requireAdminPage } from "@/lib/admin-guard";
import { enumLabel } from "@/lib/enum-labels";
import { formatDate, formatMoney } from "@/lib/format";
import { formatMessage, getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";
import { prisma } from "@/lib/prisma";
import { getAdminConversation, listAdminMessages } from "@/lib/support/queries";
import { awaiting } from "@/lib/support/state-machine";
import { parseConversationId } from "@/lib/support/validation";

export async function generateMetadata(): Promise<Metadata> {
  return { title: getTranslations(await getLocale()).conversationTitle };
}

export default async function AdminSupportConversationPage({ params }: { params: Promise<{ id: string }> }) {
  // Role re-read from the database before anything about the conversation is loaded.
  await requireAdminPage();
  const locale = await getLocale();
  const t = getTranslations(locale);

  const id = parseConversationId((await params).id);
  if (!id) notFound();
  const conversation = await getAdminConversation(prisma, id);
  if (!conversation) notFound();
  const { messages, hasEarlier } = await listAdminMessages(prisma, id);

  const customerName = conversation.customer.name || conversation.customer.email;
  const waiting = awaiting(conversation.status);
  const awaitingText = waiting === "CUSTOMER" ? t.supportSummaryAwaitingCustomer : waiting === "SUPPORT" ? t.supportSummaryAwaitingSupport : t.supportAwaitingNone;
  const order = conversation.order;

  return (
    <div className="space-y-6">
      <Breadcrumbs items={[{ label: t.adminLabel, href: "/admin" }, { label: t.support, href: "/admin/support" }, { label: conversation.subject || customerName }]} />

      <header>
        <h2 dir="auto" className="break-words text-2xl font-bold">{conversation.subject || t.supportDefaultSubject}</h2>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <SupportStatusBadge status={conversation.status} label={enumLabel(locale, "conversationStatus", conversation.status)} />
          <span className="text-sm text-muted-foreground">{awaitingText}</span>
          <span className="text-sm text-muted-foreground">· {enumLabel(locale, "supportCategory", conversation.category)}</span>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">{t.supportSharedReadNote}</p>
      </header>

      <div className="grid gap-4 md:grid-cols-2">
        <section aria-labelledby="support-customer-heading" className="rounded-xl border bg-card p-4">
          <h3 id="support-customer-heading" className="mb-2 font-semibold">{t.supportCustomerHeading}</h3>
          <p dir="auto" className="break-words text-sm">{conversation.customer.name || "—"}</p>
          <p dir="ltr" className="break-all text-sm text-muted-foreground">{conversation.customer.email}</p>
        </section>

        <section aria-labelledby="support-order-heading" className="rounded-xl border bg-card p-4">
          <h3 id="support-order-heading" className="mb-2 font-semibold">{t.supportOrderContextHeading}</h3>
          {order ? (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              <dt className="text-muted-foreground">{t.supportOrderNumber}</dt>
              <dd><Link href={`/admin/orders/${order.id}`} className="text-primary-text underline-offset-4 hover:underline" aria-label={formatMessage(t.supportOrderLinkOpen, { order: order.orderNumber })}>{order.orderNumber}</Link></dd>
              <dt className="text-muted-foreground">{t.supportOrderStatusLabel}</dt>
              <dd>{enumLabel(locale, "orderStatus", order.status)}</dd>
              <dt className="text-muted-foreground">{t.supportOrderTotal}</dt>
              <dd>{formatMoney(locale, order.totalPrice, order.currency)}</dd>
              <dt className="text-muted-foreground">{t.supportPaymentStatusLabel}</dt>
              <dd>{enumLabel(locale, "paymentMethod", order.paymentMethod)}{order.paymentStatus ? ` · ${enumLabel(locale, "paymentStatus", order.paymentStatus)}` : ""}</dd>
              <dt className="sr-only">{formatMessage(t.placedOn, { date: "" })}</dt>
              <dd className="col-span-2 text-xs text-muted-foreground">{formatMessage(t.placedOn, { date: formatDate(locale, order.createdAt) })}</dd>
            </dl>
          ) : (
            <p className="text-sm text-muted-foreground">{t.supportNoRelatedOrder}</p>
          )}
        </section>
      </div>

      <SupportStatusActions conversationId={conversation.id} status={conversation.status} />

      <SupportThread
        key={conversation.status}
        audience="admin"
        conversationId={conversation.id}
        initialMessages={messages}
        initialHasEarlier={hasEarlier}
        initialMeta={{ status: conversation.status, canReply: conversation.canReply }}
        initialOwnReadSeq={conversation.ownReadSeq}
        initialOtherReadSeq={conversation.customerReadSeq}
        pollUrl={`/api/support/admin/conversations/${conversation.id}`}
        sendAction={sendAdminSupportReplyAction}
        markReadAction={markAdminSupportReadAction}
        customerLabel={customerName}
      />
    </div>
  );
}
