import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PackageOpenIcon } from "lucide-react";
import { z } from "@/lib/zod";

import { auth } from "@/auth";
import ProductPrice from "@/components/shared/product/product-price";
import { buttonVariants } from "@/components/ui/button";
import { prisma } from "@/lib/prisma";
import { formatCount, formatMessage, getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";
import { enumLabel } from "@/lib/enum-labels";
import { formatDate, formatNumber } from "@/lib/format";

export async function generateMetadata(): Promise<Metadata> {
  return { title: getTranslations(await getLocale()).myOrders };
}

const PAGE_SIZE = 10;
const pageSchema = z.coerce.number().int().positive().catch(1);

export default async function OrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const locale = await getLocale();
  const t = getTranslations(locale);
  const session = await auth();

  if (!session?.user?.id) {
    redirect("/auth/signin?callbackUrl=/account/orders");
  }

  const requestedPage = pageSchema.parse((await searchParams).page);
  const totalOrders = await prisma.order.count({
    where: { userId: session.user.id },
  });
  const totalPages = Math.max(1, Math.ceil(totalOrders / PAGE_SIZE));
  const page = Math.min(requestedPage, totalPages);
  const orders = await prisma.order.findMany({
    where: { userId: session.user.id },
    orderBy: { createdAt: "desc" },
    skip: (page - 1) * PAGE_SIZE,
    take: PAGE_SIZE,
    include: { _count: { select: { items: true } }, payments: { select: { status: true }, take: 1 } },
  });

  return (
    <section>
      <div className="mb-6">
        <h2 className="text-2xl font-bold">{t.orderHistory}</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {t.orderHistoryIntro}
        </p>
      </div>

      {orders.length === 0 ? (
        <div className="rounded-xl border bg-card p-10 text-center">
          <PackageOpenIcon className="mx-auto size-10 text-muted-foreground" />
          <h3 className="mt-4 font-semibold">{t.noOrdersYet}</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            {t.noOrdersText}
          </p>
          <Link href="/" className={buttonVariants({ className: "mt-5" })}>
            {t.startShopping}
          </Link>
        </div>
      ) : (
        <div className="space-y-4">
          {orders.map((order) => {
            const itemCount = order._count.items;

            return (
              <article key={order.id} className="rounded-xl border bg-card p-5">
                <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
                  <div>
                    <p className="font-mono text-xs text-muted-foreground">
                      {order.orderNumber}
                    </p>
                    <p className="mt-1 font-medium">
                      {formatDate(locale, order.createdAt)} · {formatCount(locale, "orderItems", itemCount)}
                    </p>
                  </div>
                  <div className="flex items-center justify-between gap-5 sm:justify-end">
                    <div className="text-end">
                      <p className="text-xs text-muted-foreground">{formatMessage(t.orderAndPaymentStatus, { order: enumLabel(locale, "orderStatus", order.status), payment: enumLabel(locale, "paymentStatus", order.payments[0]?.status ?? "PENDING") })}</p>
                      <ProductPrice locale={locale} currency={order.currency} value={order.totalPrice.toString()} />
                    </div>
                    <Link
                      href={`/order/${order.id}`}
                      className={buttonVariants({ variant: "outline" })}
                    >
                      {t.viewOrder}
                    </Link>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {totalPages > 1 ? (
        <nav aria-label={t.orderHistoryPages} className="mt-6 flex items-center justify-between">
          <Link
            href={`/account/orders?page=${Math.max(1, page - 1)}`}
            aria-disabled={page === 1}
            className={buttonVariants({
              variant: "outline",
              className: page === 1 ? "pointer-events-none opacity-50" : undefined,
            })}
          >
            {t.previous}
          </Link>
          <span className="text-sm text-muted-foreground">
            {formatMessage(t.pageOf, { page: formatNumber(locale, page), total: formatNumber(locale, totalPages) })}
          </span>
          <Link
            href={`/account/orders?page=${Math.min(totalPages, page + 1)}`}
            aria-disabled={page === totalPages}
            className={buttonVariants({
              variant: "outline",
              className: page === totalPages ? "pointer-events-none opacity-50" : undefined,
            })}
          >
            {t.next}
          </Link>
        </nav>
      ) : null}
    </section>
  );
}
