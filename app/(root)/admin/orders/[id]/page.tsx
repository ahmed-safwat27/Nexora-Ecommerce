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

export const metadata: Metadata = { title: "Order details" };
const dateFormatter = new Intl.DateTimeFormat("en-EG", { dateStyle: "medium", timeStyle: "short" });

export default async function AdminOrderDetailsPage({ params }: { params: Promise<{ id: string }> }) {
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
      <Breadcrumbs items={[{ label: "Admin", href: "/admin" }, { label: "Orders", href: "/admin/orders" }, { label: order.orderNumber }]} />

      <section className="rounded-xl border bg-card p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="font-mono text-xs text-muted-foreground">{order.orderNumber}</p>
            <h1 className="mt-1 text-2xl font-bold">{order.user.name ?? order.user.email}</h1>
            <p className="text-sm text-muted-foreground">{order.user.email}</p>
            <p className="mt-1 text-sm text-muted-foreground">Placed {dateFormatter.format(order.createdAt)}</p>
          </div>
          <div className="text-right">
            <ProductPrice value={order.totalPrice.toString()} currency={order.currency} />
            <p className="mt-1 text-sm text-muted-foreground">Order · {order.status}</p>
          </div>
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-3 border-t pt-5">
          {next.length > 1 ? (
            <form action={updateOrderStatusAction} className="flex items-center gap-2">
              <input type="hidden" name="id" value={order.id} />
              <Select name="status" defaultValue={order.status}>
                {next.map((status) => <option key={status}>{status}</option>)}
              </Select>
              <Button type="submit">Update status</Button>
            </form>
          ) : (
            <span className="text-sm text-muted-foreground">Final status — no further transitions available.</span>
          )}
          {order.status === "DELIVERED" && latestPayment?.provider === "COD" && latestPayment.status === "PENDING" ? (
            <form action={markCodCollectedAction}>
              <input type="hidden" name="orderId" value={order.id} />
              <Button type="submit" variant="outline">Mark COD collected</Button>
            </form>
          ) : null}
        </div>
      </section>

      <div className="grid gap-6 md:grid-cols-2">
        <section className="rounded-xl border bg-card p-6">
          <h2 className="font-semibold">Delivery address snapshot</h2>
          {address.success ? (
            <address className="mt-3 not-italic text-sm leading-6 text-muted-foreground">
              <span className="block font-medium text-foreground">{address.data.fullName}</span>
              <span className="block">{address.data.address}</span>
              <span className="block">{address.data.city}, {address.data.postalCode}</span>
              <span className="block">{address.data.country}</span>
              {address.data.phone ? <span className="block">{address.data.phone}</span> : null}
              {address.data.latitude !== undefined && address.data.longitude !== undefined ? (
                <span className="mt-2 block text-xs">
                  Map location: {address.data.formattedAddress ?? `${address.data.latitude.toFixed(5)}, ${address.data.longitude.toFixed(5)}`}
                </span>
              ) : null}
            </address>
          ) : (
            <p className="mt-3 text-sm text-destructive">This order&apos;s address snapshot could not be read.</p>
          )}
        </section>

        <section className="rounded-xl border bg-card p-6">
          <h2 className="font-semibold">Payment</h2>
          <div className="mt-4 space-y-3 text-sm">
            <div className="flex justify-between"><span className="text-muted-foreground">Method</span><span>{order.paymentMethod}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">Status</span><span>{latestPayment?.status ?? "PENDING"}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">Provider</span><span>{latestPayment?.provider ?? "—"}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">Provider ref</span><span className="font-mono text-xs">{latestPayment?.providerPaymentId ?? "Not assigned"}</span></div>
            {latestPayment?.failureReason ? <div className="flex justify-between text-destructive"><span>Failure reason</span><span>{latestPayment.failureReason}</span></div> : null}
            {latestPayment?.paidAt ? <div className="flex justify-between"><span className="text-muted-foreground">Paid at</span><span>{dateFormatter.format(latestPayment.paidAt)}</span></div> : null}
          </div>
          {latestPayment && latestPayment.events.length > 0 ? (
            <details className="mt-4 border-t pt-3">
              <summary className="cursor-pointer text-sm font-medium">Payment event history ({latestPayment.events.length})</summary>
              <ul className="mt-3 space-y-1 text-xs text-muted-foreground">
                {latestPayment.events.map((event) => (
                  <li key={event.id} className="flex justify-between gap-2">
                    <span>{event.eventType}</span>
                    <span>{dateFormatter.format(event.processedAt)}</span>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </section>
      </div>

      <section className="rounded-xl border bg-card p-6">
        <h2 className="font-semibold">Order items</h2>
        <div className="mt-4 divide-y">
          {order.items.map((item) => (
            <div key={item.id} className="flex items-center gap-4 py-4 first:pt-0 last:pb-0">
              <div className="relative size-16 overflow-hidden rounded-md bg-muted">
                <Image src={item.image} alt={item.productName} fill sizes="64px" className="object-cover" />
              </div>
              <div className="min-w-0 flex-1">
                <Link href={`/product/${item.slug}`} className="font-medium hover:underline">{item.productName}</Link>
                <p className="text-sm text-muted-foreground">{item.variantName} · <span className="font-mono">{item.sku}</span></p>
                <p className="text-xs text-muted-foreground">{item.quantity} × <ProductPrice value={item.unitPrice.toString()} currency={order.currency} /></p>
              </div>
              <ProductPrice value={item.lineTotal.toString()} currency={order.currency} />
            </div>
          ))}
        </div>
        <dl className="ml-auto mt-6 max-w-sm space-y-2 border-t pt-4 text-sm">
          <div className="flex justify-between"><dt>Subtotal</dt><dd><ProductPrice value={order.subtotal.toString()} currency={order.currency} /></dd></div>
          {order.discountPrice.toString() !== "0" && order.discountPrice.toString() !== "0.00" ? (
            <div className="flex justify-between text-success"><dt>Discount{order.couponCode ? ` (${order.couponCode})` : ""}</dt><dd>-<ProductPrice value={order.discountPrice.toString()} currency={order.currency} /></dd></div>
          ) : null}
          <div className="flex justify-between"><dt>Shipping · {order.shippingMethod}</dt><dd><ProductPrice value={order.shippingPrice.toString()} currency={order.currency} /></dd></div>
          <div className="flex justify-between"><dt>Tax</dt><dd><ProductPrice value={order.taxPrice.toString()} currency={order.currency} /></dd></div>
          <div className="flex justify-between text-base font-semibold"><dt>Total · {order.currency}</dt><dd><ProductPrice value={order.totalPrice.toString()} currency={order.currency} /></dd></div>
        </dl>
      </section>

      <div>
        <Link href="/admin/orders" className={buttonVariants({ variant: "outline" })}>Back to orders</Link>
      </div>
    </div>
  );
}
