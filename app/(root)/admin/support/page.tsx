import type { Metadata } from "next";
import Link from "next/link";

import { SupportStatusBadge } from "@/components/support/support-status-badge";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { requireAdminPage } from "@/lib/admin-guard";
import { enumLabel } from "@/lib/enum-labels";
import { formatNumber } from "@/lib/format";
import { formatMessage, getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";
import { reportServerError } from "@/lib/observability";
import { prisma } from "@/lib/prisma";
import { formatSupportTime } from "@/lib/support";
import { SUPPORT_SEARCH_MAX_LENGTH, type SupportInboxView } from "@/lib/support/model";
import { getAdminQueueSummary, listAdminConversations, type AdminConversationSummary, type AdminQueueSummary, type Page } from "@/lib/support/queries";
import { adminInboxQuerySchema } from "@/lib/support/validation";

export async function generateMetadata(): Promise<Metadata> {
  return { title: getTranslations(await getLocale()).supportAdminInboxLabel };
}

const VIEW_LABEL_KEY: Record<SupportInboxView, string> = {
  all: "supportViewAll", awaiting_support: "supportViewAwaitingSupport", awaiting_customer: "supportViewAwaitingCustomer", resolved: "supportViewResolved", closed: "supportViewClosed",
};

export default async function AdminSupportPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // Role re-read from the database BEFORE any support data is touched (a layout check alone does not stop the page's own queries).
  await requireAdminPage();
  const locale = await getLocale();
  const t = getTranslations(locale);
  const dict = t as unknown as Record<string, string>;

  const raw = await searchParams;
  const query = adminInboxQuerySchema.parse({
    view: typeof raw.view === "string" ? raw.view : undefined,
    q: typeof raw.q === "string" ? raw.q : undefined,
    unread: typeof raw.unread === "string" ? raw.unread : undefined,
    cursor: typeof raw.cursor === "string" ? raw.cursor : undefined,
  });

  const href = (overrides: Partial<{ view: SupportInboxView; unread: boolean; cursor: string | null }>) => {
    const params = new URLSearchParams();
    const view = overrides.view ?? query.view;
    const unread = overrides.unread ?? query.unread === "1";
    if (view !== "all") params.set("view", view);
    if (query.q) params.set("q", query.q);
    if (unread) params.set("unread", "1");
    if (overrides.cursor) params.set("cursor", overrides.cursor);
    const qs = params.toString();
    return qs ? `/admin/support?${qs}` : "/admin/support";
  };

  let summary: AdminQueueSummary | null = null;
  let page: Page<AdminConversationSummary> | null = null;
  try {
    [summary, page] = await Promise.all([
      getAdminQueueSummary(prisma),
      listAdminConversations(prisma, { view: query.view, q: query.q, unread: query.unread === "1", cursor: query.cursor }),
    ]);
  } catch (error) {
    reportServerError("support.admin_list_failed", {}, error);
  }

  const filtered = query.view !== "all" || query.q !== "" || query.unread === "1";
  const tiles: Array<{ label: string; count: number; to: string }> = summary ? [
    { label: t.supportSummaryAwaitingSupport, count: summary.awaitingSupport, to: href({ view: "awaiting_support", unread: false }) },
    { label: t.supportSummaryAwaitingCustomer, count: summary.awaitingCustomer, to: href({ view: "awaiting_customer", unread: false }) },
    { label: t.supportSummaryResolved, count: summary.resolved, to: href({ view: "resolved", unread: false }) },
    { label: t.supportSummaryClosed, count: summary.closed, to: href({ view: "closed", unread: false }) },
    { label: t.supportSummaryUnread, count: summary.withUnread, to: href({ view: "all", unread: true }) },
  ] : [];

  return (
    <section className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold">{t.supportAdminInboxLabel}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{t.supportListIntro}</p>
        <p className="mt-1 text-xs text-muted-foreground">{t.supportSharedReadNote}</p>
      </div>

      {summary ? (
        <div>
          <ul aria-label={t.supportAdminSummaryLabel} className="grid grid-cols-2 gap-3 md:grid-cols-5">
            {tiles.map((tile) => (
              <li key={tile.label}>
                <Link href={tile.to} className="block rounded-xl border bg-card p-3 hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                  <span className="block text-2xl font-bold">{formatNumber(locale, tile.count)}</span>
                  <span className="text-xs text-muted-foreground">{tile.label}</span>
                </Link>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-muted-foreground">{t.supportCounterNote}</p>
        </div>
      ) : null}

      <nav aria-label={t.supportViewsLabel} className="flex flex-wrap gap-2">
        {(Object.keys(VIEW_LABEL_KEY) as SupportInboxView[]).map((view) => (
          <Link
            key={view}
            href={href({ view, cursor: null })}
            aria-current={query.view === view ? "page" : undefined}
            className={buttonVariants({ variant: query.view === view ? "default" : "outline", size: "sm" })}
          >
            {dict[VIEW_LABEL_KEY[view]]}
          </Link>
        ))}
      </nav>

      <form method="get" action="/admin/support" role="search" aria-label={t.supportSearchLabel} className="flex flex-wrap items-end gap-3">
        {query.view !== "all" ? <input type="hidden" name="view" value={query.view} /> : null}
        <div className="min-w-0 flex-1 basis-64">
          <label htmlFor="support-q" className="mb-1.5 block text-sm font-medium">{t.supportSearchLabel}</label>
          <Input id="support-q" name="q" type="search" dir="auto" defaultValue={query.q} maxLength={SUPPORT_SEARCH_MAX_LENGTH} placeholder={t.supportSearchPlaceholder} />
        </div>
        <label className="flex items-center gap-2 pb-2 text-sm">
          <input type="checkbox" name="unread" value="1" defaultChecked={query.unread === "1"} className="size-4" />
          {t.supportFilterUnreadOnly}
        </label>
        <Button type="submit">{t.supportSearchButton}</Button>
        {filtered ? <Link href="/admin/support" className={buttonVariants({ variant: "ghost" })}>{t.clearFilters}</Link> : null}
      </form>

      {!page ? (
        <div role="alert" className="rounded-xl border bg-card p-6">
          <h3 className="font-semibold">{t.supportListErrorTitle}</h3>
          <p className="mt-1 text-sm text-muted-foreground">{t.supportListErrorText}</p>
          <Link href={href({})} className={buttonVariants({ variant: "outline", className: "mt-4" })}>{t.supportRetry}</Link>
        </div>
      ) : page.items.length === 0 ? (
        <p className="rounded-xl border bg-card p-6 text-sm text-muted-foreground">{filtered ? t.supportResultsEmpty : t.supportInboxEmpty}</p>
      ) : (
        <ul className="space-y-3">
          {page.items.map((conversation) => (
            <li key={conversation.id}>
              <Link
                href={`/admin/support/${conversation.id}`}
                className="block rounded-xl border bg-card p-4 transition-colors hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <h3 dir="auto" className={`min-w-0 break-words ${conversation.unread ? "font-bold" : "font-semibold"}`}>{conversation.subject || t.supportDefaultSubject}</h3>
                  <SupportStatusBadge status={conversation.status} label={enumLabel(locale, "conversationStatus", conversation.status)} />
                  {conversation.unread ? <Badge variant="primary">{t.supportNewBadge}</Badge> : null}
                </div>
                <p dir="auto" className="mt-1 break-words text-sm">{conversation.customer.name || conversation.customer.email}{conversation.customer.name ? <span className="text-muted-foreground"> · {conversation.customer.email}</span> : null}</p>
                {conversation.lastMessagePreview ? <p dir="auto" className="mt-1 line-clamp-2 break-words text-sm text-muted-foreground">{conversation.lastMessagePreview}</p> : null}
                <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  <span>{enumLabel(locale, "supportCategory", conversation.category)}</span>
                  {conversation.relatedOrder ? <span>{formatMessage(t.supportRelatedOrder, { order: conversation.relatedOrder.orderNumber })}</span> : null}
                  <span>{formatMessage(t.supportLastActivity, { time: formatSupportTime(conversation.lastMessageAt, new Date(), locale) })}</span>
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}

      {page && (query.cursor || page.nextCursor) ? (
        <nav aria-label={t.supportPagesLabel} className="flex flex-wrap justify-between gap-3">
          {query.cursor ? <Link href={href({ cursor: null })} className={buttonVariants({ variant: "outline" })}>{t.supportNewestConversations}</Link> : <span />}
          {page.nextCursor ? <Link href={href({ cursor: page.nextCursor })} className={buttonVariants({ variant: "outline" })}>{t.supportOlderConversations}</Link> : null}
        </nav>
      ) : null}
    </section>
  );
}
