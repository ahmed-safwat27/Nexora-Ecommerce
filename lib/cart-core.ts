import { prisma } from "@/lib/prisma";
import { calculateCommerceSummary, type CouponRule } from "@/lib/commerce/money";
import { CART_PLACEHOLDER_IMAGE } from "@/lib/constants/cart";
import type { CartItem } from "@/lib/validators";

/**
 * Server-side cart internals shared by the cart Server Actions and the guest
 * cart merge. This module is deliberately NOT a "use server" file: everything
 * exported from a "use server" file is a publicly invokable action, which is
 * the wrong place for helpers that take a trusted user id or cart snapshot.
 */

export type CartTotals = {
  items: CartItem[];
  itemsPrice: string;
  shippingPrice: string;
  taxPrice: string;
  totalPrice: string;
  discountPrice: string;
  currency: string;
  couponCode: string | null;
};

export async function recalculateCart(items: CartItem[], couponCode?: string | null) {
  const errors: string[] = [];
  const validItems: CartItem[] = [];
  const variants = await prisma.productVariant.findMany({
    where: { id: { in: items.map((item) => item.variantId) } },
    select: {
      id: true,
      productId: true,
      stock: true,
      price: true,
      sku: true,
      name: true,
      status: true,
      product: {
        select: {
          status: true,
          name: true,
          slug: true,
          // Same ordering/selection as everywhere else in Nexora: lowest position first.
          productImages: { orderBy: { position: "asc" }, take: 1, select: { url: true } },
        },
      },
    },
  });
  const variantsById = new Map(variants.map((variant) => [variant.id, variant]));

  for (const item of items) {
    const variant = variantsById.get(item.variantId);
    if (
      !variant ||
      variant.productId !== item.productId ||
      variant.status !== "ACTIVE" ||
      variant.product.status !== "ACTIVE" ||
      variant.stock <= 0
    ) {
      errors.push(`${item.name} (${item.variantName}) is unavailable`);
      continue;
    }
    const currentPrice = variant.price.toString();
    // The stored line is only a snapshot. Every field shown to the customer is re-read from the
    // database so a rename, slug change or new primary image is never served from stale JSON.
    // Text is trimmed exactly like the cart item schema does when the stored line is parsed back,
    // otherwise padded database values would look "changed" on every read and rewrite the cart.
    const name = variant.product.name.trim();
    if (item.price !== currentPrice) errors.push(`${name} · ${variant.name} changed from ${item.price} to ${currentPrice}.`);
    const updatedItem = {
      ...item,
      name,
      slug: variant.product.slug.trim(),
      image: variant.product.productImages[0]?.url.trim() || CART_PLACEHOLDER_IMAGE,
      price: currentPrice,
      sku: variant.sku.trim(),
      variantName: variant.name.trim(),
    };
    if (item.quantity > variant.stock) { updatedItem.quantity = variant.stock; errors.push(`${name} quantity reduced to ${variant.stock}`); }
    validItems.push(updatedItem);
  }
  const coupon = couponCode ? await prisma.coupon.findUnique({ where: { code: couponCode } }) : null;
  const rule: CouponRule | null = coupon ? { ...coupon, value: coupon.value.toString(), minimumSubtotal: coupon.minimumSubtotal.toString() } : null;
  const summary = calculateCommerceSummary(validItems.map((item) => ({ unitPrice: item.price, quantity: item.quantity })), rule);
  return { validItems, itemsPrice: summary.subtotal, discountPrice: summary.discountPrice, shippingPrice: summary.shippingPrice, taxPrice: summary.taxPrice, totalPrice: summary.totalPrice, currency: summary.currency, couponCode: summary.couponCode, couponError: couponCode ? summary.couponError ?? (coupon ? null : "This coupon does not exist.") : null, errors };
}

/**
 * Persist a cart snapshot only if nobody has changed it since it was read.
 * This prevents concurrent tabs/requests from silently overwriting each other.
 */
export async function persistCartRevision(
  id: string,
  version: number,
  cart: CartTotals,
): Promise<boolean> {
  const result = await prisma.cart.updateMany({
    where: { id, version },
    data: {
      items: cart.items as unknown as object[],
      itemsPrice: cart.itemsPrice,
      shippingPrice: cart.shippingPrice,
      taxPrice: cart.taxPrice,
      totalPrice: cart.totalPrice,
      discountPrice: cart.discountPrice,
      currency: cart.currency,
      couponCode: cart.couponCode,
      version: { increment: 1 },
    },
  });

  return result.count === 1;
}
