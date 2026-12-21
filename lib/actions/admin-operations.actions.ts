"use server";

import { revalidatePath, updateTag } from "next/cache";
import { recordAdminAudit } from "@/lib/admin/audit";
import { AdminAuthorizationError, assertAdminInTransaction, getAdminActorId } from "@/lib/admin/authz";
import { prisma } from "@/lib/prisma";
import { calculateAdjustedStock } from "@/lib/admin/inventory";
import { notifyCodCollected, notifyStockChange } from "@/lib/notifications/events";
import { PRODUCTS_CACHE_TAG } from "@/lib/actions/product.actions";
import { adminCouponSchema, inventoryAdjustmentSchema, orderIdSchema } from "@/lib/validators";

export type OperationState = { success?: boolean; message?: string; fieldErrors?: Record<string, string[]> };
// Phase 6: shared authorization (session + database role), re-checked inside each transaction below.
const adminActor = getAdminActorId;

export async function adjustInventoryAction(_state: OperationState, formData: FormData): Promise<OperationState> {
  const actorId = await adminActor(); if (!actorId) return { message: "Administrator access is required." };
  const parsed = inventoryAdjustmentSchema.safeParse({ variantId: formData.get("variantId"), adjustment: formData.get("adjustment"), reason: formData.get("reason"), note: formData.get("note") });
  if (!parsed.success) return { message: "Correct the inventory adjustment.", fieldErrors: parsed.error.flatten().fieldErrors };
  try {
    await prisma.$transaction(async (tx) => {
      await assertAdminInTransaction(tx, actorId);
      const variant = await tx.productVariant.findUnique({ where: { id: parsed.data.variantId }, select: { stock: true, sku: true } });
      if (!variant) throw new Error("VARIANT_NOT_FOUND");
      let stockAfter: number;
      try { stockAfter = calculateAdjustedStock(variant.stock, parsed.data.adjustment); } catch { throw new Error("NEGATIVE_STOCK"); }
      const claimed = await tx.productVariant.updateMany({ where: { id: parsed.data.variantId, stock: variant.stock }, data: { stock: { increment: parsed.data.adjustment } } });
      if (claimed.count !== 1) throw new Error("CONCURRENT_STOCK_CHANGE");
      const entry = await tx.inventoryTransaction.create({ data: { variantId: parsed.data.variantId, actorId, adjustment: parsed.data.adjustment, stockBefore: variant.stock, stockAfter, reason: parsed.data.reason, note: parsed.data.note }, select: { id: true } });
      // Phase 7: a manual adjustment that crosses the low-stock line (or empties the variant) alerts administrators.
      await notifyStockChange(tx, { variantId: parsed.data.variantId, ledgerId: entry.id, stockBefore: variant.stock, stockAfter });
      await recordAdminAudit(tx, { actorId, action: "inventory.adjusted", resourceType: "ProductVariant", resourceId: parsed.data.variantId, metadata: { sku: variant.sku, adjustment: parsed.data.adjustment, stockBefore: variant.stock, stockAfter, reason: parsed.data.reason } });
    }, { isolationLevel: "Serializable" });
  } catch (error) {
    if (error instanceof AdminAuthorizationError) return { message: "Administrator access is required." };
    const message = error instanceof Error && error.message === "NEGATIVE_STOCK" ? "This adjustment would make stock negative." : error instanceof Error && error.message === "CONCURRENT_STOCK_CHANGE" ? "Stock changed concurrently. Review the latest value and retry." : "Unable to adjust inventory.";
    return { message };
  }
  // Stock totals are embedded in the cached public product data (used by
  // the homepage, product pages, and availability badges), so an
  // inventory adjustment needs to invalidate that cache too, not just the
  // admin-facing paths above.
  revalidatePath("/admin/inventory"); revalidatePath("/admin"); revalidatePath("/search"); updateTag(PRODUCTS_CACHE_TAG);
  return { success: true, message: "Inventory adjusted and recorded." };
}

function couponInput(formData: FormData) { return { id: formData.get("id") || undefined, code: formData.get("code"), type: formData.get("type"), value: formData.get("value"), minimumSubtotal: formData.get("minimumSubtotal"), startsAt: formData.get("startsAt"), expiresAt: formData.get("expiresAt"), usageLimit: formData.get("usageLimit"), isActive: formData.get("isActive") === "on" }; }
export async function saveCouponAction(_state: OperationState, formData: FormData): Promise<OperationState> {
  const actorId = await adminActor(); if (!actorId) return { message: "Administrator access is required." };
  const parsed = adminCouponSchema.safeParse(couponInput(formData));
  if (!parsed.success) return { message: "Correct the coupon details.", fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]> };
  try {
    await prisma.$transaction(async (tx) => {
      await assertAdminInTransaction(tx, actorId);
      const existing = parsed.data.id ? await tx.coupon.findUnique({ where: { id: parsed.data.id }, select: { usedCount: true } }) : null;
      if (existing && parsed.data.usageLimit !== undefined && parsed.data.usageLimit < existing.usedCount) throw new Error("USAGE_LIMIT");
      const data = { code: parsed.data.code, type: parsed.data.type, value: parsed.data.value, minimumSubtotal: parsed.data.minimumSubtotal, startsAt: parsed.data.startsAt, expiresAt: parsed.data.expiresAt, usageLimit: parsed.data.usageLimit ?? null, isActive: parsed.data.isActive };
      const coupon = parsed.data.id ? await tx.coupon.update({ where: { id: parsed.data.id }, data }) : await tx.coupon.create({ data });
      await recordAdminAudit(tx, { actorId, action: parsed.data.id ? "coupon.updated" : "coupon.created", resourceType: "Coupon", resourceId: coupon.id, metadata: { code: coupon.code, isActive: coupon.isActive } });
    });
  } catch (error) {
    if (error instanceof AdminAuthorizationError) return { message: "Administrator access is required." };
    if (error instanceof Error && error.message === "USAGE_LIMIT") return { message: "Usage limit cannot be lower than current usage." };
    if (error instanceof Error && "code" in error && error.code === "P2002") return { message: "This coupon code already exists." };
    return { message: "Unable to save the coupon." };
  }
  revalidatePath("/admin/coupons"); return { success: true, message: "Coupon saved." };
}

export async function markCodCollectedAction(formData: FormData): Promise<void> {
  const actorId = await adminActor(); if (!actorId) return;
  const id = orderIdSchema.safeParse(formData.get("orderId")); if (!id.success) return;
  try {
  await prisma.$transaction(async (tx) => {
    await assertAdminInTransaction(tx, actorId);
    const order = await tx.order.findUnique({ where: { id: id.data }, include: { payments: { where: { provider: "COD" }, orderBy: { createdAt: "desc" }, take: 1 } } });
    const payment = order?.payments[0];
    if (!order || order.paymentMethod !== "COD" || order.status !== "DELIVERED" || !payment || payment.status !== "PENDING") return;
    const claimed = await tx.payment.updateMany({ where: { id: payment.id, status: "PENDING" }, data: { status: "PAID", paidAt: new Date() } });
    if (claimed.count !== 1) return;
    await recordAdminAudit(tx, { actorId, action: "payment.cod_collected", resourceType: "Payment", resourceId: payment.id, metadata: { orderId: order.id, orderNumber: order.orderNumber, amount: payment.amount.toString(), currency: payment.currency } });
    // Phase 7: the customer is told the cash collection was recorded, from the persisted payment, by the caller that won the claim.
    await notifyCodCollected(tx, { id: payment.id, amount: payment.amount.toFixed(2), currency: payment.currency }, { id: order.id, userId: order.userId, orderNumber: order.orderNumber });
  });
  } catch (error) { if (error instanceof AdminAuthorizationError) return; throw error; }
  revalidatePath("/admin/orders"); revalidatePath("/admin/payments"); revalidatePath(`/order/${id.data}`); revalidatePath("/admin");
}
