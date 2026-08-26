"use server";

import { revalidatePath, updateTag } from "next/cache";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { isAdminRole } from "@/lib/auth-utils";
import { canTransitionOrderStatus } from "@/lib/order-utils";
import { prisma } from "@/lib/prisma";
import { reportServerError } from "@/lib/observability";
import { getCatalogSortPrice } from "@/lib/catalog-utils";
import { CATEGORIES_CACHE_TAG, PRODUCTS_CACHE_TAG } from "@/lib/actions/product.actions";
import { productFromFormData } from "@/lib/admin/product-form-data";
import { adminProductSchema, categoryIdSchema, categorySchema, orderIdSchema, orderStatusSchema, productIdSchema } from "@/lib/validators";

export type AdminActionState = { success?: boolean; message?: string; fieldErrors?: Record<string, string[]> };

async function hasAdminAccess() {
  const session = await auth();
  if (!session?.user?.id) return false;
  const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { role: true } });
  return isAdminRole(user?.role);
}

async function adminActorId() {
  const session = await auth();
  if (!session?.user?.id) return null;
  const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { role: true } });
  return isAdminRole(user?.role) ? session.user.id : null;
}

function actionError(error: unknown, fallback: string): AdminActionState {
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
  if (!(await hasAdminAccess())) return { success: false, message: "Administrator access is required." };
  const parsed = adminProductSchema.safeParse(productFromFormData(formData));
  if (!parsed.success) return { success: false, message: "Please correct the highlighted fields.", fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]> };
  try { await prisma.product.create({ data: productWrite(parsed.data) }); }
  catch (error) { return actionError(error, "Unable to create the product."); }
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
      const sortPrice = getCatalogSortPrice(parsed.data.variants);
      await tx.productImage.deleteMany({ where: { productId: id.data } });
      const existing = await tx.productVariant.findMany({ where: { productId: id.data }, select: { id: true, stock: true, sku: true } });
      const existingById = new Map(existing.map((variant) => [variant.id, variant]));
      for (const variant of parsed.data.variants) {
        const data = { sku: variant.sku, name: variant.name, size: variant.size, color: variant.color, price: variant.price, compareAtPrice: variant.compareAtPrice ?? null, stock: variant.stock, status: variant.status, isDefault: variant.isDefault };
        if (variant.id) {
          const current = existingById.get(variant.id); if (!current) throw new Error("Variant does not belong to this product.");
          await tx.productVariant.update({ where: { id: variant.id }, data });
          if (current.stock !== variant.stock) await tx.inventoryTransaction.create({ data: { variantId: variant.id, actorId, adjustment: variant.stock - current.stock, stockBefore: current.stock, stockAfter: variant.stock, reason: "CORRECTION", note: "Adjusted from product editor" } });
        } else await tx.productVariant.create({ data: { productId: id.data, ...data } });
      }
      const retained = parsed.data.variants.flatMap((variant) => variant.id ? [variant.id] : []);
      await tx.productVariant.updateMany({ where: { productId: id.data, id: { notIn: retained } }, data: { status: "ARCHIVED", isDefault: false } });
      await tx.product.update({ where: { id: id.data }, data: { name: parsed.data.name, slug: parsed.data.slug, categoryId: parsed.data.categoryId, brand: parsed.data.brand, description: parsed.data.description, shortDescription: parsed.data.shortDescription, price: sortPrice, compareAtPrice: parsed.data.compareAtPrice ?? null, status: parsed.data.status, isFeatured: parsed.data.isFeatured, productImages: { create: parsed.data.images.map((url, position) => ({ url, altText: parsed.data.name, position })) } } });
      await tx.adminAuditEvent.create({ data: { actorId, action: "product.updated", resourceType: "Product", resourceId: id.data, metadata: { slug: parsed.data.slug } } });
    }, { isolationLevel: "Serializable" });
  } catch (error) { return actionError(error, "Unable to update the product."); }
  revalidatePath("/"); revalidatePath("/search"); revalidatePath(`/product/${parsed.data.slug}`); revalidatePath("/admin/products"); updateTag(PRODUCTS_CACHE_TAG);
  return { success: true, message: "Product updated successfully." };
}

export async function archiveProductAction(formData: FormData): Promise<void> {
  const actorId = await adminActorId(); if (!actorId) return;
  const id = productIdSchema.safeParse(formData.get("id")); if (!id.success) return;
  await prisma.$transaction(async (tx) => {
    await tx.product.updateMany({ where: { id: id.data }, data: { status: "ARCHIVED", isFeatured: false } });
    await tx.productVariant.updateMany({ where: { productId: id.data }, data: { status: "ARCHIVED" } });
    await tx.adminAuditEvent.create({ data: { actorId, action: "product.archived", resourceType: "Product", resourceId: id.data } });
  });
  revalidatePath("/"); revalidatePath("/search"); revalidatePath("/admin/products"); updateTag(PRODUCTS_CACHE_TAG);
}

export async function deleteProductAction(formData: FormData): Promise<void> {
  const actorId = await adminActorId(); if (!actorId) return;
  const id = productIdSchema.safeParse(formData.get("id")); if (!id.success) return;

  await prisma.$transaction(async (tx) => {
    const product = await tx.product.findUnique({ where: { id: id.data }, select: { id: true, slug: true } });
    if (!product) return;

    await tx.product.delete({ where: { id: id.data } });
    await tx.adminAuditEvent.create({
      data: {
        actorId,
        action: "product.deleted",
        resourceType: "Product",
        resourceId: id.data,
        metadata: { slug: product.slug },
      },
    });
  });

  revalidatePath("/"); revalidatePath("/search"); revalidatePath("/admin/products"); updateTag(PRODUCTS_CACHE_TAG);
}

export async function createCategoryAction(_state: AdminActionState, formData: FormData): Promise<AdminActionState> {
  if (!(await hasAdminAccess())) return { success: false, message: "Administrator access is required." };
  const parsed = categorySchema.safeParse({ name: formData.get("name"), slug: formData.get("slug"), description: formData.get("description"), status: formData.get("status") });
  if (!parsed.success) return { success: false, message: "Please correct the category fields.", fieldErrors: parsed.error.flatten().fieldErrors };
  try { await prisma.category.create({ data: parsed.data }); } catch (error) { return actionError(error, "Unable to create the category."); }
  revalidatePath("/admin/categories"); revalidatePath("/search"); updateTag(CATEGORIES_CACHE_TAG); return { success: true, message: "Category created." };
}

export async function updateCategoryAction(_state: AdminActionState, formData: FormData): Promise<AdminActionState> {
  const actorId = await adminActorId(); if (!actorId) return { success: false, message: "Administrator access is required." };
  const id = categoryIdSchema.safeParse(formData.get("id"));
  const parsed = categorySchema.safeParse({ name: formData.get("name"), slug: formData.get("slug"), description: formData.get("description"), status: formData.get("status") });
  if (!id.success || !parsed.success) return { success: false, message: "Please correct the category fields.", fieldErrors: parsed.success ? undefined : parsed.error.flatten().fieldErrors };
  try { await prisma.$transaction(async (tx) => { await tx.category.update({ where: { id: id.data }, data: parsed.data }); if (parsed.data.status === "ARCHIVED") await tx.product.updateMany({ where: { categoryId: id.data }, data: { status: "ARCHIVED", isFeatured: false } }); await tx.adminAuditEvent.create({ data: { actorId, action: "category.updated", resourceType: "Category", resourceId: id.data, metadata: { slug: parsed.data.slug, status: parsed.data.status } } }); }); }
  catch (error) { return actionError(error, "Unable to update the category."); }
  // A status change can archive every product in the category (see the
  // transaction above), so both caches need invalidating, not just categories.
  revalidatePath("/admin/categories"); revalidatePath("/search"); revalidatePath(`/categories/${parsed.data.slug}`); updateTag(CATEGORIES_CACHE_TAG); updateTag(PRODUCTS_CACHE_TAG);
  return { success: true, message: "Category updated." };
}

export async function archiveCategoryAction(formData: FormData): Promise<void> {
  const actorId = await adminActorId(); if (!actorId) return;
  const id = categoryIdSchema.safeParse(formData.get("id")); if (!id.success) return;
  await prisma.$transaction(async (tx) => {
    await tx.category.updateMany({ where: { id: id.data }, data: { status: "ARCHIVED" } });
    await tx.product.updateMany({ where: { categoryId: id.data }, data: { status: "ARCHIVED", isFeatured: false } });
    await tx.adminAuditEvent.create({ data: { actorId, action: "category.archived", resourceType: "Category", resourceId: id.data } });
  });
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

  await prisma.$transaction(async (tx) => {
    const order = await tx.order.findUnique({ where: { id: id.data }, include: { items: true, payments: { orderBy: { createdAt: "desc" }, take: 1 } } });
    if (!order) return;

    const currentStatus = orderStatusSchema.safeParse(order.status);
    if (
      !currentStatus.success ||
      !canTransitionOrderStatus(currentStatus.data, status.data)
    ) {
      return;
    }
    const payment = order.payments[0];
    if (status.data === "CANCELLED" && payment && ["AUTHORIZED", "PAID", "PARTIALLY_REFUNDED"].includes(payment.status)) {
      return;
    }

    const claimed = await tx.order.updateMany({
      where: { id: order.id, status: currentStatus.data },
      data: { status: status.data },
    });
    if (claimed.count !== 1) return;

    if (status.data === "CANCELLED" && currentStatus.data !== "CANCELLED") {
      for (const item of order.items) {
        await tx.productVariant.updateMany({
          where: { id: item.variantId, productId: item.productId },
          data: { stock: { increment: item.quantity } },
        });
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
    await tx.adminAuditEvent.create({ data: { actorId, action: "order.status_changed", resourceType: "Order", resourceId: order.id, metadata: { orderNumber: order.orderNumber, from: currentStatus.data, to: status.data } } });
  });

  revalidatePath("/admin/orders");
  revalidatePath(`/order/${id.data}`);
  revalidatePath("/account/orders");
}
