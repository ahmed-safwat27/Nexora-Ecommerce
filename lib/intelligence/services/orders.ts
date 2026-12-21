import { z } from "@/lib/zod";

import type { PrismaClient } from "@/lib/generated/prisma/client";
import { moneyToCents } from "@/lib/commerce/money";

/**
 * Owner-scoped order status for the Customer AI.
 *
 * AUTHORIZATION IS HERE, IN THE QUERY. Every read constrains by BOTH the order identity and `userId`, and `userId` is a parameter
 * supplied by the server from the verified session principal (never from the model, the client or a tool argument). A number that
 * belongs to someone else therefore returns the same "not found" as a number that does not exist: no ownership oracle.
 *
 * MINIMIZATION. The `shippingAddress` column is NOT SELECTED unless `includeDeliveryAddress` is true, and then only `city` and the
 * street `address` line leave this function: never the phone, full name, coordinates, place id, notes or postal code. Item snapshots
 * give names, quantities and unit prices only (no internal ids, SKUs or image URLs). No payment-provider ids, checkout URLs or
 * failure reasons are read.
 *
 * STATES. The order's own status and the latest payment's status are reported SEPARATELY and verbatim; `isPaid` is true only when the
 * latest payment row says PAID (an order being CONFIRMED or SHIPPED does not mean it is paid, and an online order may be PENDING).
 * There is no shipment-tracking data in Nexora, so none is reported: `trackingAvailable` is always false.
 */
export type OrderDb = Pick<PrismaClient, "order">;

export const ORDER_NUMBER_PATTERN = /^NX-[0-9A-F]{12}$/;
export const MAX_ORDERS_LISTED = 5;

export type OwnOrderView = Readonly<{
  orderNumber: string;
  placedAt: string;
  orderStatus: "PENDING" | "CONFIRMED" | "PROCESSING" | "SHIPPED" | "DELIVERED" | "CANCELLED";
  paymentMethod: "COD" | "ONLINE";
  payment: Readonly<{ status: "PENDING" | "AUTHORIZED" | "PAID" | "FAILED" | "CANCELLED" | "REFUNDED" | "PARTIALLY_REFUNDED"; paidAt: string | null }> | null;
  isPaid: boolean;
  deliveredAt: string | null;
  cancelledAt: string | null;
  currency: string;
  subtotalCents: number;
  discountCents: number;
  shippingCents: number;
  totalCents: number;
  items: ReadonlyArray<Readonly<{ productName: string; variantName: string; quantity: number; unitPriceCents: number }>>;
  deliveryAddress?: Readonly<{ city: string; address: string }>;
}>;

export type OwnOrdersResult = Readonly<{ orders: readonly OwnOrderView[]; trackingAvailable: false }>;

const USER_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const addressSubset = z.object({ city: z.string().max(100), address: z.string().max(200) });

export async function getOwnOrders(
  db: OrderDb,
  userId: string,
  args: { orderNumber?: string; includeDeliveryAddress: boolean; limit?: number },
): Promise<OwnOrdersResult> {
  // Prisma DROPS a filter whose value is `undefined`, so a missing owner would silently turn `where: { userId }` into "every customer's
  // orders". The type says string, but nothing at runtime enforced it: refuse anything that is not a real user id before touching the database.
  if (typeof userId !== "string" || !USER_ID_PATTERN.test(userId)) throw new Error("getOwnOrders requires the authenticated user's id");

  const select = {
    orderNumber: true,
    createdAt: true,
    status: true,
    paymentMethod: true,
    currency: true,
    subtotal: true,
    discountPrice: true,
    shippingPrice: true,
    totalPrice: true,
    deliveredAt: true,
    cancelledAt: true,
    // Selected only on request: see MINIMIZATION above.
    ...(args.includeDeliveryAddress ? { shippingAddress: true } : {}),
    items: { orderBy: { id: "asc" as const }, take: 50, select: { productName: true, variantName: true, quantity: true, unitPrice: true } },
    payments: { orderBy: { createdAt: "desc" as const }, take: 1, select: { status: true, paidAt: true } },
  };

  const number = args.orderNumber?.trim().toUpperCase();
  const rows = number
    ? await db.order.findMany({ where: { orderNumber: number, userId }, take: 1, select })
    : await db.order.findMany({ where: { userId }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: Math.min(args.limit ?? MAX_ORDERS_LISTED, MAX_ORDERS_LISTED), select });

  const orders = rows.map((row): OwnOrderView => {
    const latest = row.payments[0] ?? null;
    let deliveryAddress: OwnOrderView["deliveryAddress"];
    if (args.includeDeliveryAddress && "shippingAddress" in row) {
      const parsed = addressSubset.safeParse(row.shippingAddress);
      if (parsed.success) deliveryAddress = { city: parsed.data.city, address: parsed.data.address };
    }
    return {
      orderNumber: row.orderNumber,
      placedAt: row.createdAt.toISOString(),
      orderStatus: row.status,
      paymentMethod: row.paymentMethod,
      payment: latest ? { status: latest.status, paidAt: latest.paidAt ? latest.paidAt.toISOString() : null } : null,
      isPaid: latest?.status === "PAID",
      deliveredAt: row.deliveredAt ? row.deliveredAt.toISOString() : null,
      cancelledAt: row.cancelledAt ? row.cancelledAt.toISOString() : null,
      currency: row.currency,
      subtotalCents: moneyToCents(row.subtotal.toFixed(2)),
      discountCents: moneyToCents(row.discountPrice.toFixed(2)),
      shippingCents: moneyToCents(row.shippingPrice.toFixed(2)),
      totalCents: moneyToCents(row.totalPrice.toFixed(2)),
      items: row.items.map((i) => ({ productName: i.productName, variantName: i.variantName, quantity: i.quantity, unitPriceCents: moneyToCents(i.unitPrice.toFixed(2)) })),
      ...(deliveryAddress ? { deliveryAddress } : {}),
    };
  });
  return { orders, trackingAvailable: false };
}
