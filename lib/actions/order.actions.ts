"use server";

import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { deductVariantStock } from "@/lib/admin/inventory";
import { buildTrustedCheckoutSummary, CommerceError } from "@/lib/commerce/checkout";
import { getPaymentProvider, isPaymobEnabled } from "@/lib/payments";
import { prisma } from "@/lib/prisma";
import { reportServerError } from "@/lib/observability";
import { parseOptionalLocation } from "@/lib/commerce/location";
import { notifyOrderPlaced, notifyStockChange } from "@/lib/notifications/events";
import { echoSubmittedValues, type SubmittedCheckoutValues } from "@/lib/checkout/form-state";
import { getAddress } from "@/lib/addresses/address-book";
import { saveCheckoutAddressForOrder, type CheckoutSaveOutcome } from "@/lib/addresses/checkout-save";
import { addressIdSchema, checkoutSchema, orderIdSchema, shippingAddressSchema, type ShippingAddress } from "@/lib/validators";

/**
 * `values` echoes the customer's own submitted text fields and payment method
 * on every failure, so the form can never lose them (see
 * `lib/checkout/form-state.ts`). It never contains the checkout key,
 * coordinates, or anything server-side. `error` is always a curated message:
 * no stack traces, database errors or secrets are ever returned.
 */
export type CheckoutActionState = { error?: string; fieldErrors?: Record<string, string[]>; values?: SubmittedCheckoutValues };
type SelectedMethod = "COD" | "PAYMOB";
type CreatedOrder = { id: string; redirectUrl?: string };

function checkoutFromFormData(formData: FormData) {
  return { fullName: formData.get("fullName"), address: formData.get("address"), city: formData.get("city"), postalCode: formData.get("postalCode"), country: formData.get("country"), phone: formData.get("phone"), deliveryNotes: formData.get("deliveryNotes"), paymentMethod: formData.get("paymentMethod"), shippingMethod: formData.get("shippingMethod"), checkoutKey: formData.get("checkoutKey") };
}
function orderNumber() { return `NX-${randomBytes(6).toString("hex").toUpperCase()}`; }
function splitName(fullName: string) { const [firstName, ...rest] = fullName.trim().split(/\s+/); return { firstName, lastName: rest.join(" ") || firstName }; }

async function startPaymobAttempt(orderId: string, idempotencyKey: string): Promise<string> {
  if (!isPaymobEnabled()) throw new CommerceError("CART_CHANGED", "Paymob checkout is not configured.");
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { user: { select: { email: true } }, items: true, payments: { where: { idempotencyKey }, take: 1 } },
  });
  const payment = order?.payments[0];
  if (!order || !payment || order.paymentMethod !== "ONLINE" || order.currency !== "EGP" || order.status !== "PENDING") throw new CommerceError("CART_CHANGED", "This order cannot start a Paymob payment.");
  if (payment.checkoutUrl) return payment.checkoutUrl;
  if (payment.status !== "PENDING" || payment.provider !== "PAYMOB") throw new CommerceError("CART_CHANGED", "This payment attempt is no longer payable.");
  const initiationClaim = await prisma.payment.updateMany({ where: { id: payment.id, status: "PENDING", initiationStartedAt: null }, data: { initiationStartedAt: new Date() } });
  if (initiationClaim.count !== 1) throw new CommerceError("CART_CHANGED", "Paymob checkout is already being prepared. Refresh your order in a moment.");
  const address = shippingAddressSchema.parse(order.shippingAddress);
  if (!address.phone) throw new CommerceError("CART_CHANGED", "Add a phone number before starting Paymob checkout.");
  const name = splitName(address.fullName);
  try {
    const result = await getPaymentProvider("PAYMOB").createPayment({
      orderId: order.id, orderNumber: order.orderNumber, amount: order.totalPrice.toString(), currency: order.currency, idempotencyKey,
      customer: { ...name, email: order.user.email, phone: address.phone, address: address.address, city: address.city, country: address.country, postalCode: address.postalCode },
      items: [{ name: `Nexora order ${order.orderNumber}`, description: `${order.items.length} order line${order.items.length === 1 ? "" : "s"}`, amount: order.totalPrice.toString(), quantity: 1 }],
    });
    if (!result.redirectUrl || !result.providerPaymentId) throw new Error("Paymob did not return a hosted checkout URL.");
    const claimed = await prisma.payment.updateMany({ where: { id: payment.id, status: "PENDING", providerPaymentId: null }, data: { providerPaymentId: result.providerPaymentId, checkoutUrl: result.redirectUrl } });
    if (claimed.count !== 1) {
      const current = await prisma.payment.findUnique({ where: { id: payment.id }, select: { checkoutUrl: true } });
      if (current?.checkoutUrl) return current.checkoutUrl;
      throw new Error("Payment attempt changed concurrently.");
    }
    console.info("commerce.payment.created", { orderId: order.id, paymentId: payment.id, provider: "PAYMOB" });
    return result.redirectUrl;
  } catch (error) {
    await prisma.payment.updateMany({ where: { id: payment.id, status: "PENDING", providerPaymentId: null }, data: { status: "FAILED", failureReason: "Payment intention could not be created." } });
    reportServerError("commerce.payment.creation_failed", { orderId: order.id, paymentId: payment.id }, error);
    throw new CommerceError("CART_CHANGED", "We couldn't start Paymob checkout. Your order is saved and can be retried.");
  }
}

async function createOrder(userId: string, checkoutKey: string, address: ShippingAddress, method: SelectedMethod): Promise<CreatedOrder> {
  const existing = await prisma.order.findUnique({ where: { userId_checkoutKey: { userId, checkoutKey } }, include: { payments: { where: { idempotencyKey: checkoutKey }, take: 1 } } });
  if (existing) return { id: existing.id, redirectUrl: existing.payments[0]?.checkoutUrl ?? undefined };
  if (method === "PAYMOB" && !isPaymobEnabled()) throw new CommerceError("CART_CHANGED", "Paymob checkout is not configured.");
  const provider = method === "COD" ? getPaymentProvider("COD") : null;
  try {
    const orderId = await prisma.$transaction(async (tx) => {
      const repeated = await tx.order.findUnique({ where: { userId_checkoutKey: { userId, checkoutKey } }, select: { id: true } });
      if (repeated) return repeated.id;
      const summary = await buildTrustedCheckoutSummary(userId, { client: tx, rejectChanges: true });
      if (summary.currency !== "EGP") throw new CommerceError("CART_CHANGED", "Checkout currency must be EGP.");
      const number = orderNumber();
      for (const item of summary.items) {
        // Atomic conditional decrement (stock >= quantity) + its InventoryTransaction, in this same transaction.
        const deducted = await deductVariantStock(tx, { variantId: item.variantId, productId: item.productId, quantity: item.quantity, actorId: userId, reason: "SALE", note: `Order ${number}` });
        if (!deducted) throw new CommerceError("STOCK_CHANGED", `${item.name} · ${item.variantName} became unavailable. Review your cart and try again.`);
        // Phase 7: a sale that crosses the low-stock line (or empties the variant) alerts administrators, in this same transaction.
        await notifyStockChange(tx, { variantId: item.variantId, ledgerId: deducted.ledgerId, stockBefore: deducted.stockBefore, stockAfter: deducted.stockAfter });
      }
      if (summary.couponId && summary.couponUsedCount !== null) {
        const used = await tx.coupon.updateMany({ where: { id: summary.couponId, usedCount: summary.couponUsedCount, isActive: true, OR: [{ usageLimit: null }, { usageLimit: { gt: summary.couponUsedCount } }] }, data: { usedCount: { increment: 1 } } });
        if (used.count !== 1) throw new CommerceError("COUPON_INVALID", "This coupon was exhausted while you were ordering. Review your cart and try again.");
      }
      const order = await tx.order.create({ data: {
        orderNumber: number, checkoutKey, userId, shippingAddress: address, paymentMethod: method === "COD" ? "COD" : "ONLINE", shippingMethod: "STANDARD", currency: summary.currency,
        subtotal: summary.subtotal, discountPrice: summary.discountPrice, shippingPrice: summary.shippingPrice, taxPrice: summary.taxPrice, totalPrice: summary.totalPrice, couponCode: summary.couponCode,
        status: method === "COD" ? "CONFIRMED" : "PENDING",
        items: { create: summary.items.map((item) => ({ productId: item.productId, categoryId: item.categoryId, categoryName: item.categoryName, variantId: item.variantId, sku: item.sku, productName: item.name, variantName: item.variantName, slug: item.slug, image: item.image, unitPrice: item.price, quantity: item.quantity, lineTotal: item.lineTotal })) },
      }, select: { id: true, orderNumber: true } });
      if (method === "COD") {
        const intent = await provider!.createPayment({ orderId: order.id, orderNumber: order.orderNumber, amount: summary.totalPrice, currency: summary.currency, idempotencyKey: checkoutKey });
        await tx.payment.create({ data: { orderId: order.id, provider: "COD", method: "COD", status: intent.status, amount: summary.totalPrice, currency: summary.currency, providerPaymentId: intent.providerPaymentId, idempotencyKey: checkoutKey } });
      } else {
        await tx.payment.create({ data: { orderId: order.id, provider: "PAYMOB", method: "ONLINE", status: "PENDING", amount: summary.totalPrice, currency: summary.currency, idempotencyKey: checkoutKey } });
      }
      // Phase 7: notify the customer (order placed) and every administrator (new order) in the same transaction as the order
      // itself, so a rollback (stock/coupon/cart conflict) never leaves an orphaned notification and a commit never leaves an
      // order without one. Each notification has a stable event identity (UNIQUE userId + dedupeKey, ON CONFLICT DO NOTHING),
      // so a transaction retried after a serialization failure cannot duplicate them. A replay of the same checkoutKey returns
      // above before reaching this point.
      await notifyOrderPlaced(tx, { id: order.id, userId, orderNumber: order.orderNumber, totalPrice: summary.totalPrice, currency: summary.currency, paymentMethod: method === "COD" ? "COD" : "ONLINE" });
      const cleared = await tx.cart.updateMany({ where: { id: summary.cartId, userId, version: summary.cartVersion }, data: { items: [], itemsPrice: "0.00", discountPrice: "0.00", shippingPrice: "0.00", taxPrice: "0.00", totalPrice: "0.00", couponCode: null, currency: "EGP", version: { increment: 1 } } });
      if (cleared.count !== 1) throw new CommerceError("CART_CHANGED", "Your cart changed while the order was being created. Review it and try again.");
      // Phase 4D: the checkout address is deliberately NOT written back to the customer's saved address.
      // It used to replace `User.address` after every order, silently overwriting the default address
      // (and its map pin). Saving a checkout address is an explicit address-book action (Phase 4E); the
      // order keeps its own immutable `shippingAddress` snapshot either way.
      console.info("commerce.order.created", { orderId: order.id, orderNumber: order.orderNumber, paymentMethod: method, currency: summary.currency });
      return order.id;
    }, { isolationLevel: "Serializable" });
    return method === "PAYMOB" ? { id: orderId, redirectUrl: await startPaymobAttempt(orderId, checkoutKey) } : { id: orderId };
  } catch (error) {
    if (error instanceof Error && "code" in error && (error.code === "P2002" || error.code === "P2034")) {
      const repeated = await prisma.order.findUnique({ where: { userId_checkoutKey: { userId, checkoutKey } }, include: { payments: { where: { idempotencyKey: checkoutKey }, take: 1 } } });
      if (repeated) return { id: repeated.id, redirectUrl: repeated.payments[0]?.checkoutUrl ?? undefined };
      if (error.code === "P2034") throw new CommerceError("CART_CHANGED", "Another checkout request was processed at the same time. Review your cart and try again.");
    }
    throw error;
  }
}

function checkoutFailure(formData: FormData, error: string, fieldErrors?: Record<string, string[]>): CheckoutActionState {
  return { error, ...(fieldErrors ? { fieldErrors } : {}), values: echoSubmittedValues(formData) };
}

export async function placeOrderAction(_state: CheckoutActionState, formData: FormData): Promise<CheckoutActionState> {
  const session = await auth();
  if (!session?.user?.id) return checkoutFailure(formData, "Please sign in before placing your order.");
  const parsed = checkoutSchema.safeParse(checkoutFromFormData(formData));
  if (!parsed.success) return checkoutFailure(formData, "Please correct the highlighted checkout details.", parsed.error.flatten().fieldErrors);
  // Phase 4E: a submitted saved-address id is only ever a claim. It is checked against the signed-in
  // customer here, and an id that is malformed, missing or another customer's gets the same generic answer.
  // It never supplies address contents: the order address below is the validated form, edits included.
  const rawSavedAddressId = formData.get("savedAddressId");
  if (typeof rawSavedAddressId === "string" && rawSavedAddressId.trim() !== "") {
    const savedAddressId = addressIdSchema.safeParse(rawSavedAddressId);
    const owned = savedAddressId.success ? await getAddress(session.user.id, savedAddressId.data) : null;
    if (!owned) return checkoutFailure(formData, "We couldn't find that address.");
  }
  const baseAddress = shippingAddressSchema.parse(parsed.data);
  const location = parseOptionalLocation(formData);
  const address: ShippingAddress = location ? shippingAddressSchema.parse({ ...baseAddress, ...location }) : baseAddress;
  let result: CreatedOrder;
  try { result = await createOrder(session.user.id, parsed.data.checkoutKey, address, parsed.data.paymentMethod); }
  catch (error) {
    if (error instanceof CommerceError) return checkoutFailure(formData, error.message);
    reportServerError("commerce.order.creation_failed", { userId: session.user.id }, error);
    return checkoutFailure(formData, "Unable to create your order right now. Please try again.");
  }
  // Phase 4E: saving the address is opt-in (`saveAddress=true` is sent only by the checked box) and happens only
  // after the order is committed, so it can never block, change or roll back the order or its snapshot.
  // Phase 4F: the save is bound to the order this request RESOLVED to. `createOrder` returns the existing order for
  // a repeated checkout key, so the address is saved only if the submitted one is exactly that order's committed
  // snapshot, and it is saved from the snapshot (see `saveCheckoutAddressForOrder`).
  let saveOutcome: CheckoutSaveOutcome | undefined;
  if (formData.get("saveAddress") === "true") {
    saveOutcome = await saveCheckoutAddressForOrder(session.user.id, result.id, address);
    if (saveOutcome === "saved") { revalidatePath("/account/addresses"); revalidatePath("/account/profile"); }
  }
  redirect(result.redirectUrl ?? `/order/${result.id}${saveOutcome ? `?addressSave=${saveOutcome}` : ""}`);
}

export async function retryPaymobPaymentAction(formData: FormData): Promise<void> {
  const session = await auth(); if (!session?.user?.id) redirect("/auth/signin");
  const id = orderIdSchema.safeParse(formData.get("orderId"));
  const key = orderIdSchema.safeParse(formData.get("idempotencyKey"));
  if (!id.success || !key.success) redirect("/account/orders");
  const order = await prisma.order.findFirst({ where: { id: id.data, userId: session.user.id, status: "PENDING", paymentMethod: "ONLINE", currency: "EGP", payments: { none: { status: "CANCELLED" } } }, select: { id: true, totalPrice: true } });
  if (!order) redirect(`/order/${id.data}`);
  await prisma.payment.upsert({ where: { orderId_idempotencyKey: { orderId: order.id, idempotencyKey: key.data } }, update: {}, create: { orderId: order.id, provider: "PAYMOB", method: "ONLINE", status: "PENDING", amount: order.totalPrice, currency: "EGP", idempotencyKey: key.data } });
  const url = await startPaymobAttempt(order.id, key.data);
  redirect(url);
}
