import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { LifeBuoyIcon } from "lucide-react";

import { auth } from "@/auth";
import { SupportStatusBadge } from "@/components/support/support-status-badge";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { reportServerError } from "@/lib/observability";
import { enumLabel } from "@/lib/enum-labels";
import { formatMessage, getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";
import { prisma } from "@/lib/prisma";
import { formatSupportTime, SUPPORT_AUTO_REPLY_HOURS } from "@/lib/support";
import { listCustomerConversations, type CustomerConversationSummary, type Page } from "@/lib/support/queries";
import { isUuidString } from "@/lib/support/validation";

export async function generateMetadata(): Promise<Metadata> {
  return { title: getTranslations(await getLocale()).support };
}

export default async function SupportPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await auth();
  const locale = await getLocale();
  const t = getTranslations(locale);
  const userId = session?.user?.id;
  if (!isUuidString(userId)) redirect("/auth/signin?callbackUrl=/account/support");

  const params = await searchParams;
  const cursor = typeof params.cursor === "string" ? params.cursor : undefined;

  let page: Page<CustomerConversationSummary> | null = null;
  try {
    page = await listCustomerConversations(prisma, userId, { cursor });
  } catch (error) {
    reportServerError("support.customer_list_failed", {}, error);
  }

  return (
    <section>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold">{t.supportListTitle}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{t.supportListIntroCustomer}</p>
          <p className="mt-1 text-sm text-muted-foreground">{formatMessage(t.supportHoursLabel, { hours: SUPPORT_AUTO_REPLY_HOURS[locale] })}</p>
        </div>
        <Link href="/account/support/new" className={buttonVariants()}>{t.supportNewRequest}</Link>
      </div>

      {!page ? (
        <div role="alert" className="rounded-xl border bg-card p-6">
          <h3 className="font-semibold">{t.supportListErrorTitle}</h3>
          <p className="mt-1 text-sm text-muted-foreground">{t.supportListErrorText}</p>
          <Link href="/account/support" className={buttonVariants({ variant: "outline", className: "mt-4" })}>{t.supportRetry}</Link>
        </div>
      ) : page.items.length === 0 ? (
        <div className="rounded-xl border bg-card p-8 text-center">
          <LifeBuoyIcon className="mx-auto size-8 text-primary" aria-hidden="true" />
          <h3 className="mt-3 font-semibold">{t.supportEmptyTitle}</h3>
          <p className="mt-1 text-sm text-muted-foreground">{t.supportEmptyText}</p>
        </div>
      ) : (
        <ul className="space-y-3">
          {page.items.map((conversation) => (
            <li key={conversation.id}>
              <Link
                href={`/account/support/${conversation.id}`}
                className="block rounded-xl border bg-card p-4 transition-colors hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className={`min-w-0 break-words ${conversation.unread ? "font-bold" : "font-semibold"}`} dir="auto">{conversation.subject || t.supportDefaultSubject}</h3>
                  <SupportStatusBadge status={conversation.status} label={enumLabel(locale, "conversationStatus", conversation.status)} />
                  {conversation.unread ? <Badge variant="primary">{t.supportUnreadReply}</Badge> : null}
                </div>
                {conversation.lastMessagePreview ? <p dir="auto" className="mt-2 line-clamp-2 break-words text-sm text-muted-foreground">{conversation.lastMessagePreview}</p> : null}
                <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  <span>{enumLabel(locale, "supportCategory", conversation.category)}</span>
                  {conversation.relatedOrder ? <span>{formatMessage(t.supportRelatedOrder, { order: conversation.relatedOrder.orderNumber })}</span> : null}
                  <span>{conversation.latestFromSupport ? t.supportLatestFromSupport : t.supportLatestFromYou}</span>
                  <span>{formatMessage(t.supportLastActivity, { time: formatSupportTime(conversation.lastMessageAt, new Date(), locale) })}</span>
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}

      {page && (cursor || page.nextCursor) ? (
        <nav aria-label={t.supportPagesLabel} className="mt-6 flex flex-wrap justify-between gap-3">
          {cursor ? <Link href="/account/support" className={buttonVariants({ variant: "outline" })}>{t.supportNewestConversations}</Link> : <span />}
          {page.nextCursor ? <Link href={`/account/support?cursor=${encodeURIComponent(page.nextCursor)}`} className={buttonVariants({ variant: "outline" })}>{t.supportOlderConversations}</Link> : null}
        </nav>
      ) : null}
    </section>
  );
}
