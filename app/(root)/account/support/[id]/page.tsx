import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { auth } from "@/auth";
import { SupportStatusBadge } from "@/components/support/support-status-badge";
import { SupportThread } from "@/components/support/support-thread";
import { markCustomerSupportReadAction, sendCustomerSupportMessageAction } from "@/lib/actions/support.actions";
import { enumLabel } from "@/lib/enum-labels";
import { formatMessage, getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";
import { prisma } from "@/lib/prisma";
import { SUPPORT_AUTO_REPLY_HOURS } from "@/lib/support";
import { getCustomerConversation, listCustomerMessages } from "@/lib/support/queries";
import { awaiting } from "@/lib/support/state-machine";
import { isUuidString, parseConversationId } from "@/lib/support/validation";

export async function generateMetadata(): Promise<Metadata> {
  return { title: getTranslations(await getLocale()).supportConversationDefaultHeading };
}

export default async function SupportConversationPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  const locale = await getLocale();
  const t = getTranslations(locale);
  const userId = session?.user?.id;
  if (!isUuidString(userId)) redirect("/auth/signin?callbackUrl=/account/support");

  // A malformed id, a missing conversation and another customer's conversation all end in the same 404.
  const id = parseConversationId((await params).id);
  if (!id) notFound();
  const conversation = await getCustomerConversation(prisma, userId, id);
  if (!conversation) notFound();
  const { messages, hasEarlier } = await listCustomerMessages(prisma, userId, id);

  const waiting = awaiting(conversation.status);
  const awaitingText = waiting === "CUSTOMER" ? t.supportAwaitingYou : waiting === "SUPPORT" ? t.supportAwaitingSupport : t.supportAwaitingNone;

  return (
    <section className="space-y-6">
      <div>
        <Link href="/account/support" className="text-sm text-primary-text underline-offset-4 hover:underline">{t.supportBackToList}</Link>
        <h2 dir="auto" className="mt-3 break-words text-2xl font-bold">{conversation.subject || t.supportConversationDefaultHeading}</h2>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <SupportStatusBadge status={conversation.status} label={enumLabel(locale, "conversationStatus", conversation.status)} />
          <span className="text-sm text-muted-foreground">{awaitingText}</span>
        </div>
        <dl className="mt-3 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
          <dt className="text-muted-foreground">{t.supportCategoryHeading}</dt>
          <dd>{enumLabel(locale, "supportCategory", conversation.category)}</dd>
          {conversation.relatedOrder ? (
            <>
              <dt className="text-muted-foreground">{t.supportOrderNumber}</dt>
              <dd><Link href="/account/orders" className="text-primary-text underline-offset-4 hover:underline" aria-label={formatMessage(t.supportOrderLinkOpen, { order: conversation.relatedOrder.orderNumber })}>{formatMessage(t.supportOrderLink, { order: conversation.relatedOrder.orderNumber })}</Link></dd>
            </>
          ) : null}
        </dl>
        <p className="mt-2 text-xs text-muted-foreground">{formatMessage(t.supportHoursLabel, { hours: SUPPORT_AUTO_REPLY_HOURS[locale] })}</p>
      </div>

      <SupportThread
        key={conversation.status}
        audience="customer"
        conversationId={conversation.id}
        initialMessages={messages}
        initialHasEarlier={hasEarlier}
        initialMeta={{ status: conversation.status, canReply: conversation.canReply }}
        initialOwnReadSeq={conversation.ownReadSeq}
        initialOtherReadSeq={conversation.supportReadSeq}
        pollUrl={`/api/support/conversation/${conversation.id}`}
        sendAction={sendCustomerSupportMessageAction}
        markReadAction={markCustomerSupportReadAction}
      />
    </section>
  );
}
