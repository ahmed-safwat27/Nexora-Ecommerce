"use server";

import { revalidatePath, updateTag } from "next/cache";
import { redirect } from "next/navigation";
import { recordAdminAudit } from "@/lib/admin/audit";
import { AdminAuthorizationError, assertAdminInTransaction, getAdminActorId } from "@/lib/admin/authz";
import { restoreVariantStock } from "@/lib/admin/inventory";
import { notifyOrderStatusChanged, notifyStockChange } from "@/lib/notifications/events";
import { canTransitionOrderStatus } from "@/lib/order-utils";
import { prisma } from "@/lib/prisma";
import { reportServerError } from "@/lib/observability";
import { getCatalogSortPrice } from "@/lib/catalog-utils";
import { CATEGORIES_CACHE_TAG, PRODUCTS_CACHE_TAG } from "@/lib/actions/product.actions";
import { productFromFormData } from "@/lib/admin/product-form-data";
import { adminProductSchema, categoryIdSchema, categorySchema, orderIdSchema, orderStatusSchema, productIdSchema } from "@/lib/validators";

export type AdminActionState = { success?: boolean; message?: string; fieldErrors?: Record<string, string[]> };

// Phase 6: one authorization path for every admin mutation (lib/admin/authz.ts). The administrator is derived from the
// session AND the database role before any input is read, and every transaction below re-checks the role again inside
// itself with a row lock, so a demotion cannot slip in between the check and the write.
const adminActorId = getAdminActorId;

function actionError(error: unknown, fallback: string): AdminActionState {
  if (error instanceof AdminAuthorizationError) return { success: false, message: "Administrator access is required." };
  if (error instanceof Error && "code" in error && error.code === "P2002") {
    const target = JSON.stringify("meta" in error ? error.meta : "");
    return { success: false, message: target.includes("sku") ? "This SKU already exists." : target.includes("slug") ? "This slug already exists." : "A unique catalog value already exists." };
  }
  reportServerError("admin.catalog_mutation_failed", { operation: fallback }, error);
  return { success: false, message: fallback };
}

function productWrite(data: ReturnType<typeof adminProductSchema.parse>) {
  const sortPrice = getCatalogSortPrice(data.variants);
  return {
    name: data.name, slug: data.slug, categoryId: data.categoryId, brand: data.brand,
    description: data.description, shortDescription: data.shortDescription, price: sortPrice,
    compareAtPrice: data.compareAtPrice ?? null, status: data.status, isFeatured: data.isFeatured,
    productImages: { create: data.images.map((url, position) => ({ url, altText: data.name, position })) },
    variants: { create: data.variants.map((variant) => ({ ...variant, compareAtPrice: variant.compareAtPrice ?? null })) },
  };
}

export async function createProductAction(_state: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const actorId = await adminActorId(); if (!actorId) return { success: false, message: "Administrator access is required." };
  const parsed = adminProductSchema.safeParse(productFromFormData(formData));
  if (!parsed.success) return { success: false, message: "Please correct the highlighted fields.", fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]> };
  try {
    await prisma.$transaction(async (tx) => {
      await assertAdminInTransaction(tx, actorId);
      const created = await tx.product.create({ data: productWrite(parsed.data), select: { id: true, slug: true, variants: { select: { id: true, stock: true } } } });
      // Initial stock is a stock change like any other: it gets a ledger entry (stockBefore 0) so the ledger always explains the level.
      for (const variant of created.variants) {
        if (variant.stock > 0) await tx.inventoryTransaction.create({ data: { variantId: variant.id, actorId, adjustment: variant.stock, stockBefore: 0, stockAfter: variant.stock, reason: "RESTOCK", note: "Initial stock from product editor" } });
      }
      await recordAdminAudit(tx, { actorId, action: "product.created", resourceType: "Product", resourceId: created.id, metadata: { slug: created.slug, variantCount: created.variants.length } });
    });
  } catch (error) { return actionError(error, "Unable to create the product."); }
  revalidatePath("/"); revalidatePath("/search"); revalidatePath("/admin/products"); updateTag(PRODUCTS_CACHE_TAG);
  redirect("/admin/products");
}

export async function updateProductAction(_state: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const actorId = await adminActorId(); if (!actorId) return { success: false, message: "Administrator access is required." };
  const id = productIdSchema.safeParse(formData.get("id"));
  const parsed = adminProductSchema.safeParse(productFromFormData(formData));
  if (!id.success || !parsed.success) return { success: false, message: "Please correct the highlighted fields.", fieldErrors: parsed.success ? undefined : parsed.error.flatten().fieldErrors as Record<string, string[]> };
  try {
    await prisma.$transaction(async (tx) => {
      await assertAdminInTransaction(tx, actorId);
      const sortPrice = getCatalogSortPrice(parsed.data.variants);
      await tx.productImage.deleteMany({ where: { productId: id.data } });
      const existing = await tx.productVariant.findMany({ where: { productId: id.data }, select: { id: true, stock: true, sku: true } });
      const existingById = new Map(existing.map((variant) => [variant.id, variant]));
      // Phase 7: stock reductions made here are reported (after the product row is final) only if they cross the low-stock line.
      const stockChanges: Array<{ variantId: string; ledgerId: string; stockBefore: number; stockAfter: number }> = [];
      for (const variant of parsed.data.variants) {
        const data = { sku: variant.sku, name: variant.name, size: variant.size, color: variant.color, price: variant.price, compareAtPrice: variant.compareAtPrice ?? null, stock: variant.stock, status: variant.status, isDefault: variant.isDefault };
        if (variant.id) {
          const current = existingById.get(variant.id); if (!current) throw new Error("Variant does not belong to this product.");
          await tx.productVariant.update({ where: { id: variant.id }, data });
          if (current.stock !== variant.stock) {
            const entry = await tx.inventoryTransaction.create({ data: { variantId: variant.id, actorId, adjustment: variant.stock - current.stock, stockBefore: current.stock, stockAfter: variant.stock, reason: "CORRECTION", note: "Adjusted from product editor" }, select: { id: true } });
            stockChanges.push({ variantId: variant.id, ledgerId: entry.id, stockBefore: current.stock, stockAfter: variant.stock });
          }
        } else {
          const created = await tx.productVariant.create({ data: { productId: id.data, ...data }, select: { id: true } });
          if (variant.stock > 0) await tx.inventoryTransaction.create({ data: { variantId: created.id, actorId, adjustment: variant.stock, stockBefore: 0, stockAfter: variant.stock, reason: "RESTOCK", note: "Initial stock from product editor" } });
        }
      }
      const retained = parsed.data.variants.flatMap((variant) => variant.id ? [variant.id] : []);
      await tx.productVariant.updateMany({ where: { productId: id.data, id: { notIn: retained } }, data: { status: "ARCHIVED", isDefault: false } });
      await tx.product.update({ where: { id: id.data }, data: { name: parsed.data.name, slug: parsed.data.slug, categoryId: parsed.data.categoryId, brand: parsed.data.brand, description: parsed.data.description, shortDescription: parsed.data.shortDescription, price: sortPrice, compareAtPrice: parsed.data.compareAtPrice ?? null, status: parsed.data.status, isFeatured: parsed.data.isFeatured, productImages: { create: parsed.data.images.map((url, position) => ({ url, altText: parsed.data.name, position })) } } });
      for (const change of stockChanges) await notifyStockChange(tx, change);
      await recordAdminAudit(tx, { actorId, action: "product.updated", resourceType: "Product", resourceId: id.data, metadata: { slug: parsed.data.slug } });
    }, { isolationLevel: "Serializable" });
  } catch (error) { return actionError(error, "Unable to update the product."); }
  revalidatePath("/"); revalidatePath("/search"); revalidatePath(`/product/${parsed.data.slug}`); revalidatePath("/admin/products"); updateTag(PRODUCTS_CACHE_TAG);
  return { success: true, message: "Product updated successfully." };
}

export async function archiveProductAction(formData: FormData): Promise<void> {
  const actorId = await adminActorId(); if (!actorId) return;
  const id = productIdSchema.safeParse(formData.get("id")); if (!id.success) return;
  try {
    await prisma.$transaction(async (tx) => {
      await assertAdminInTransaction(tx, actorId);
      await tx.product.updateMany({ where: { id: id.data }, data: { status: "ARCHIVED", isFeatured: false } });
      await tx.productVariant.updateMany({ where: { productId: id.data }, data: { status: "ARCHIVED" } });
      await recordAdminAudit(tx, { actorId, action: "product.archived", resourceType: "Product", resourceId: id.data });
    });
  } catch (error) { if (error instanceof AdminAuthorizationError) return; throw error; }
  revalidatePath("/"); revalidatePath("/search"); revalidatePath("/admin/products"); updateTag(PRODUCTS_CACHE_TAG);
}

export async function deleteProductAction(formData: FormData): Promise<void> {
  const actorId = await adminActorId(); if (!actorId) return;
  const id = productIdSchema.safeParse(formData.get("id")); if (!id.success) return;

  try {
    await prisma.$transaction(async (tx) => {
      await assertAdminInTransaction(tx, actorId);
      const product = await tx.product.findUnique({ where: { id: id.data }, select: { id: true, slug: true } });
      if (!product) return;

      await tx.product.delete({ where: { id: id.data } });
      await recordAdminAudit(tx, { actorId, action: "product.deleted", resourceType: "Product", resourceId: id.data, metadata: { slug: product.slug } });
    });
  } catch (error) {
    if (error instanceof AdminAuthorizationError) return;
    // Stock-ledger rows and order history reference the product's variants and are retained on purpose (Restrict), so a product
    // that has ever been stocked or sold cannot be hard-deleted. Nothing changed (the transaction rolled back, so no
    // product.deleted audit exists); the administrator archives it instead.
    if (error instanceof Error && "code" in error && error.code === "P2003") return;
    throw error;
  }

  revalidatePath("/"); revalidatePath("/search"); revalidatePath("/admin/products"); updateTag(PRODUCTS_CACHE_TAG);
}

export async function createCategoryAction(_state: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const actorId = await adminActorId(); if (!actorId) return { success: false, message: "Administrator access is required." };
  const parsed = categorySchema.safeParse({ name: formData.get("name"), slug: formData.get("slug"), description: formData.get("description"), status: formData.get("status") });
  if (!parsed.success) return { success: false, message: "Please correct the category fields.", fieldErrors: parsed.error.flatten().fieldErrors };
  try {
    await prisma.$transaction(async (tx) => {
      await assertAdminInTransaction(tx, actorId);
      const created = await tx.category.create({ data: parsed.data, select: { id: true, slug: true, status: true } });
      await recordAdminAudit(tx, { actorId, action: "category.created", resourceType: "Category", resourceId: created.id, metadata: { slug: created.slug, status: created.status } });
    });
  } catch (error) { return actionError(error, "Unable to create the category."); }
  revalidatePath("/admin/categories"); revalidatePath("/search"); updateTag(CATEGORIES_CACHE_TAG); return { success: true, message: "Category created." };
}

export async function updateCategoryAction(_state: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const actorId = await adminActorId(); if (!actorId) return { success: false, message: "Administrator access is required." };
  const id = categoryIdSchema.safeParse(formData.get("id"));
  const parsed = categorySchema.safeParse({ name: formData.get("name"), slug: formData.get("slug"), description: formData.get("description"), status: formData.get("status") });
  if (!id.success || !parsed.success) return { success: false, message: "Please correct the category fields.", fieldErrors: parsed.success ? undefined : parsed.error.flatten().fieldErrors };
  try { await prisma.$transaction(async (tx) => { await assertAdminInTransaction(tx, actorId); await tx.category.update({ where: { id: id.data }, data: parsed.data }); if (parsed.data.status === "ARCHIVED") await tx.product.updateMany({ where: { categoryId: id.data }, data: { status: "ARCHIVED", isFeatured: false } }); await recordAdminAudit(tx, { actorId, action: "category.updated", resourceType: "Category", resourceId: id.data, metadata: { slug: parsed.data.slug, status: parsed.data.status } }); }); }
  catch (error) { return actionError(error, "Unable to update the category."); }
  // A status change can archive every product in the category (see the
  // transaction above), so both caches need invalidating, not just categories.
  revalidatePath("/admin/categories"); revalidatePath("/search"); revalidatePath(`/categories/${parsed.data.slug}`); updateTag(CATEGORIES_CACHE_TAG); updateTag(PRODUCTS_CACHE_TAG);
  return { success: true, message: "Category updated." };
}

export async function archiveCategoryAction(formData: FormData): Promise<void> {
  const actorId = await adminActorId(); if (!actorId) return;
  const id = categoryIdSchema.safeParse(formData.get("id")); if (!id.success) return;
  try {
    await prisma.$transaction(async (tx) => {
      await assertAdminInTransaction(tx, actorId);
      await tx.category.updateMany({ where: { id: id.data }, data: { status: "ARCHIVED" } });
      await tx.product.updateMany({ where: { categoryId: id.data }, data: { status: "ARCHIVED", isFeatured: false } });
      await recordAdminAudit(tx, { actorId, action: "category.archived", resourceType: "Category", resourceId: id.data });
    });
  } catch (error) { if (error instanceof AdminAuthorizationError) return; throw error; }
  revalidatePath("/admin/categories"); revalidatePath("/search"); revalidatePath("/"); updateTag(CATEGORIES_CACHE_TAG); updateTag(PRODUCTS_CACHE_TAG);
}

export async function updateOrderStatusAction(formData: FormData): Promise<void> {
  const actorId = await adminActorId();
  if (!actorId) {
    return;
  }

  const id = orderIdSchema.safeParse(formData.get("id"));
  const status = orderStatusSchema.safeParse(formData.get("status"));
  if (!id.success || !status.success) return;

  try {
  await prisma.$transaction(async (tx) => {
    await assertAdminInTransaction(tx, actorId);
    // Phase 6: every payment of the order is considered (not just the newest). Money held or collected on ANY attempt
    // blocks cancellation; refunds are recorded separately (lib/payments/recorded-refunds.ts) and never cancel an order.
    const order = await tx.order.findUnique({ where: { id: id.data }, include: { items: true, payments: { select: { status: true } } } });
    if (!order) return;

    const currentStatus = orderStatusSchema.safeParse(order.status);
    if (
      !currentStatus.success ||
      !canTransitionOrderStatus(currentStatus.data, status.data)
    ) {
      return;
    }
    if (status.data === "CANCELLED" && order.payments.some((payment) => ["AUTHORIZED", "PAID", "PARTIALLY_REFUNDED"].includes(payment.status))) {
      return;
    }

    const claimed = await tx.order.updateMany({
      where: { id: order.id, status: currentStatus.data },
      data: { status: status.data },
    });
    if (claimed.count !== 1) return;

    if (status.data === "CANCELLED" && currentStatus.data !== "CANCELLED") {
      // Runs only for the caller that won the status claim above, so stock is
      // restored (and ledgered) exactly once per order. A variant that no
      // longer exists is skipped: nothing changed, so nothing is recorded.
      for (const item of order.items) {
        await restoreVariantStock(tx, { variantId: item.variantId, productId: item.productId, quantity: item.quantity, actorId, reason: "RETURN", note: `Order ${order.orderNumber} cancelled` });
      }
      await tx.payment.updateMany({
        where: { orderId: order.id, status: { in: ["PENDING", "FAILED"] } },
        data: { status: "CANCELLED" },
      });
    }

    const delivered = status.data === "DELIVERED";
    await tx.order.update({
      where: { id: order.id },
      data: {
        deliveredAt: delivered ? new Date() : order.deliveredAt,
        cancelledAt: status.data === "CANCELLED" ? new Date() : order.cancelledAt,
      },
    });
    await recordAdminAudit(tx, { actorId, action: "order.status_changed", resourceType: "Order", resourceId: order.id, metadata: { orderNumber: order.orderNumber, from: currentStatus.data, to: status.data } });
    // Phase 7: tell the customer, in this transaction, only for a real transition that THIS caller won above (so a repeated
    // submit, a stale form or a concurrent request cannot notify twice) and never for "same status again".
    await notifyOrderStatusChanged(tx, { id: order.id, userId: order.userId, orderNumber: order.orderNumber }, currentStatus.data, status.data);
  });
  } catch (error) { if (error instanceof AdminAuthorizationError) return; throw error; }

  revalidatePath("/admin/orders");
  revalidatePath(`/order/${id.data}`);
  revalidatePath("/account/orders");
}
