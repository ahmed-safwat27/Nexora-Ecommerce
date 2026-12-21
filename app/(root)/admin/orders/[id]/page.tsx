import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/auth";
import { isAdminRole } from "@/lib/auth-utils";
import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import ProductPrice from "@/components/shared/product/product-price";
import { Button, buttonVariants } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { updateOrderStatusAction } from "@/lib/actions/admin.actions";
import { markCodCollectedAction } from "@/lib/actions/admin-operations.actions";
import { canTransitionOrderStatus, ORDER_STATUSES } from "@/lib/order-utils";
import { prisma } from "@/lib/prisma";
import { orderIdSchema, orderStatusSchema, shippingAddressSchema } from "@/lib/validators";
import { formatMessage, getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";
import { enumLabel } from "@/lib/enum-labels";
import { formatDateTime, formatNumber } from "@/lib/format";

export async function generateMetadata(): Promise<Metadata> {
  return { title: getTranslations(await getLocale()).orderDetails };
}

export default async function AdminOrderDetailsPage({ params }: { params: Promise<{ id: string }> }) {
  const locale = await getLocale();
  const t = getTranslations(locale);
  const session = await auth();
  if (!session?.user) redirect("/auth/signin?callbackUrl=/admin");
  const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { role: true } });
  if (!isAdminRole(user?.role)) notFound();

  const id = orderIdSchema.safeParse((await params).id);
  if (!id.success) notFound();

  const order = await prisma.order.findUnique({
    where: { id: id.data },
    include: {
      user: { select: { name: true, email: true } },
      items: { orderBy: { id: "asc" } },
      payments: { orderBy: { createdAt: "desc" }, include: { events: { orderBy: { processedAt: "desc" } } } },
    },
  });
  if (!order) notFound();

  const address = shippingAddressSchema.safeParse(order.shippingAddress);
  const latestPayment = order.payments[0];
  const current = orderStatusSchema.safeParse(order.status);
  const next = current.success ? ORDER_STATUSES.filter((status) => canTransitionOrderStatus(current.data, status)) : [];

  return (
    <div className="space-y-6">
      <Breadcrumbs items={[{ label: t.adminLabel, href: "/admin" }, { label: t.footerOrders, href: "/admin/orders" }, { label: order.orderNumber }]} />

      <section className="rounded-xl border bg-card p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="font-mono text-xs text-muted-foreground">{order.orderNumber}</p>
            <h1 className="mt-1 text-2xl font-bold">{order.user.name ?? order.user.email}</h1>
            <p className="text-sm text-muted-foreground">{order.user.email}</p>
            <p className="mt-1 text-sm text-muted-foreground">{formatMessage(t.placedOn, { date: formatDateTime(locale, order.createdAt) })}</p>
          </div>
          <div className="text-end">
            <ProductPrice locale={locale} value={order.totalPrice.toString()} currency={order.currency} />
            <p className="mt-1 text-sm text-muted-foreground">{formatMessage(t.orderDotStatus, { status: enumLabel(locale, "orderStatus", order.status) })}</p>
          </div>
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-3 border-t pt-5">
          {next.length > 1 ? (
            <form action={updateOrderStatusAction} className="flex items-center gap-2">
              <input type="hidden" name="id" value={order.id} />
              <Select name="status" aria-label={t.adminFilterOrderStatus} defaultValue={order.status}>
                {next.map((status) => <option key={status} value={status}>{enumLabel(locale, "orderStatus", status)}</option>)}
              </Select>
              <Button type="submit">{t.updateStatus}</Button>
            </form>
          ) : (
            <span className="text-sm text-muted-foreground">{t.finalStatusNoTransitions}</span>
          )}
          {order.status === "DELIVERED" && latestPayment?.provider === "COD" && latestPayment.status === "PENDING" ? (
            <form action={markCodCollectedAction}>
              <input type="hidden" name="orderId" value={order.id} />
              <Button type="submit" variant="outline">{t.markCodCollected}</Button>
            </form>
          ) : null}
        </div>
      </section>

      <div className="grid gap-6 md:grid-cols-2">
        <section className="rounded-xl border bg-card p-6">
          <h2 className="font-semibold">{t.deliveryAddressSnapshot}</h2>
          {address.success ? (
            <address className="mt-3 not-italic text-sm leading-6 text-muted-foreground">
              <span className="block font-medium text-foreground">{address.data.fullName}</span>
              <span className="block">{address.data.address}</span>
              <span className="block">{address.data.city}, {address.data.postalCode}</span>
              <span className="block">{address.data.country}</span>
              {address.data.phone ? <span className="block">{address.data.phone}</span> : null}
              {address.data.deliveryNotes ? (
                <span className="mt-2 block">
                  <span className="block text-xs font-medium text-foreground">{t.deliveryNotesHeading}</span>
                  <span className="block whitespace-pre-line break-words" dir="auto">{address.data.deliveryNotes}</span>
                </span>
              ) : null}
              {address.data.latitude !== undefined && address.data.longitude !== undefined ? (
                <span className="mt-2 block text-xs">
                  {formatMessage(t.mapLocationLabel, { location: address.data.formattedAddress ?? `${address.data.latitude.toFixed(5)}, ${address.data.longitude.toFixed(5)}` })}
                </span>
              ) : null}
            </address>
          ) : (
            <p className="mt-3 text-sm text-destructive-text">{t.addressUnreadable}</p>
          )}
        </section>

        <section className="rounded-xl border bg-card p-6">
          <h2 className="font-semibold">{t.paymentHeading}</h2>
          <div className="mt-4 space-y-3 text-sm">
            <div className="flex justify-between"><span className="text-muted-foreground">{t.methodLabel}</span><span>{enumLabel(locale, "paymentMethod", order.paymentMethod)}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">{t.statusCol}</span><span>{enumLabel(locale, "paymentStatus", latestPayment?.status ?? "PENDING")}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">{t.providerLabel}</span><span>{latestPayment?.provider ? enumLabel(locale, "paymentProvider", latestPayment.provider) : "—"}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">{t.providerRef}</span><span className="font-mono text-xs">{latestPayment?.providerPaymentId ?? t.notAssigned}</span></div>
            {latestPayment?.failureReason ? <div className="flex justify-between text-destructive-text"><span>{t.failureReason}</span><span>{latestPayment.failureReason}</span></div> : null}
            {latestPayment?.paidAt ? <div className="flex justify-between"><span className="text-muted-foreground">{t.paidAt}</span><span>{formatDateTime(locale, latestPayment.paidAt)}</span></div> : null}
          </div>
          {latestPayment && latestPayment.events.length > 0 ? (
            <details className="mt-4 border-t pt-3">
              <summary className="cursor-pointer text-sm font-medium">{formatMessage(t.paymentEventHistory, { count: formatNumber(locale, latestPayment.events.length) })}</summary>
              <ul className="mt-3 space-y-1 text-xs text-muted-foreground">
                {latestPayment.events.map((event) => (
                  <li key={event.id} className="flex justify-between gap-2">
                    <span>{event.eventType}</span>
                    <span>{formatDateTime(locale, event.processedAt)}</span>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </section>
      </div>

      <section className="rounded-xl border bg-card p-6">
        <h2 className="font-semibold">{t.orderItemsHeading}</h2>
        <div className="mt-4 divide-y">
          {order.items.map((item) => (
            <div key={item.id} className="flex items-center gap-4 py-4 first:pt-0 last:pb-0">
              <div className="relative size-16 overflow-hidden rounded-md bg-muted">
                <Image src={item.image} alt={item.productName} fill sizes="64px" className="object-cover" />
              </div>
              <div className="min-w-0 flex-1">
                <Link href={`/product/${item.slug}`} className="font-medium hover:underline">{item.productName}</Link>
                <p className="text-sm text-muted-foreground">{item.variantName} · <span className="font-mono">{item.sku}</span></p>
                <p className="text-xs text-muted-foreground">{formatNumber(locale, item.quantity)} × <ProductPrice locale={locale} value={item.unitPrice.toString()} currency={order.currency} /></p>
              </div>
              <ProductPrice locale={locale} value={item.lineTotal.toString()} currency={order.currency} />
            </div>
          ))}
        </div>
        <dl className="ms-auto mt-6 max-w-sm space-y-2 border-t pt-4 text-sm">
          <div className="flex justify-between"><dt>{t.subtotal}</dt><dd><ProductPrice locale={locale} value={order.subtotal.toString()} currency={order.currency} /></dd></div>
          {order.discountPrice.toString() !== "0" && order.discountPrice.toString() !== "0.00" ? (
            <div className="flex justify-between text-success-text"><dt>{t.discount}{order.couponCode ? ` (${order.couponCode})` : ""}</dt><dd>-<ProductPrice locale={locale} value={order.discountPrice.toString()} currency={order.currency} /></dd></div>
          ) : null}
          <div className="flex justify-between"><dt>{formatMessage(t.shippingWithMethod, { method: enumLabel(locale, "shippingMethod", order.shippingMethod) })}</dt><dd><ProductPrice locale={locale} value={order.shippingPrice.toString()} currency={order.currency} /></dd></div>
          <div className="flex justify-between"><dt>{t.tax}</dt><dd><ProductPrice locale={locale} value={order.taxPrice.toString()} currency={order.currency} /></dd></div>
          <div className="flex justify-between text-base font-semibold"><dt>{formatMessage(t.totalWithCurrency, { currency: order.currency })}</dt><dd><ProductPrice locale={locale} value={order.totalPrice.toString()} currency={order.currency} /></dd></div>
        </dl>
      </section>

      <div>
        <Link href="/admin/orders" className={buttonVariants({ variant: "outline" })}>{t.backToOrders}</Link>
      </div>
    </div>
  );
}
