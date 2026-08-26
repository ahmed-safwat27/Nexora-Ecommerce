import "server-only";
import type { Prisma } from "@/lib/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { parseCartItems, mergeCartItems } from "@/lib/cart-utils";
import { calculateCommerceSummary, centsToMoney, moneyToCents, type CouponRule } from "@/lib/commerce/money";
import type { CartItem } from "@/lib/validators";

type DbClient = typeof prisma | Prisma.TransactionClient;
export class CommerceError extends Error {
  constructor(public readonly code: "EMPTY_CART" | "ITEM_UNAVAILABLE" | "STOCK_CHANGED" | "PRICE_CHANGED" | "COUPON_INVALID" | "CART_CHANGED", message: string) { super(message); }
}

export type TrustedCheckoutSummary = {
  cartId: string;
  cartVersion: number;
  items: Array<CartItem & { lineTotal: string; categoryId: string; categoryName: string }>;
  subtotal: string;
  discountPrice: string;
  shippingPrice: string;
  taxPrice: string;
  totalPrice: string;
  currency: string;
  couponCode: string | null;
  couponId: string | null;
  couponUsedCount: number | null;
  changes: string[];
};

export async function buildTrustedCheckoutSummary(userId: string, options: { client?: DbClient; rejectChanges?: boolean } = {}): Promise<TrustedCheckoutSummary> {
  const client = options.client ?? prisma;
  const cart = await client.cart.findUnique({ where: { userId } });
  const persisted = parseCartItems(cart?.items);
  if (!cart || persisted.length === 0) throw new CommerceError("EMPTY_CART", "Your cart is empty.");

  const variants = await client.productVariant.findMany({
    where: { id: { in: persisted.map((item) => item.variantId) } },
    select: { id: true, productId: true, sku: true, name: true, price: true, stock: true, status: true, product: { select: { status: true, name: true, slug: true, categoryId: true, category: { select: { name: true } }, productImages: { orderBy: { position: "asc" }, take: 1, select: { url: true } } } } },
  });
  const byId = new Map(variants.map((variant) => [variant.id, variant]));
  const trusted: CartItem[] = [];
  const changes: string[] = [];
  for (const item of persisted) {
    const variant = byId.get(item.variantId);
    if (!variant || variant.productId !== item.productId || variant.status !== "ACTIVE" || variant.product.status !== "ACTIVE") throw new CommerceError("ITEM_UNAVAILABLE", `${item.name} · ${item.variantName} is no longer available.`);
    if (variant.stock < item.quantity) throw new CommerceError("STOCK_CHANGED", `${item.name} · ${variant.name} only has ${variant.stock} available. Review your cart before ordering.`);
    const price = variant.price.toString();
    if (price !== item.price) changes.push(`${variant.product.name} · ${variant.name} changed from ${item.price} to ${price}.`);
    trusted.push({ productId: variant.productId, variantId: variant.id, sku: variant.sku, variantName: variant.name, name: variant.product.name, slug: variant.product.slug, image: variant.product.productImages[0]?.url ?? item.image, price, quantity: item.quantity });
  }
  if (options.rejectChanges && changes.length) throw new CommerceError("PRICE_CHANGED", `A price changed: ${changes.join(" ")} Review your cart before ordering.`);
  const items = mergeCartItems([], trusted);
  const coupon = cart.couponCode ? await client.coupon.findUnique({ where: { code: cart.couponCode } }) : null;
  const rule: CouponRule | null = coupon ? { ...coupon, value: coupon.value.toString(), minimumSubtotal: coupon.minimumSubtotal.toString() } : null;
  const totals = calculateCommerceSummary(items.map((item) => ({ unitPrice: item.price, quantity: item.quantity })), rule);
  if (cart.couponCode && totals.couponError) throw new CommerceError("COUPON_INVALID", totals.couponError);
  return {
    cartId: cart.id, cartVersion: cart.version,
    items: items.map((item) => { const variant = byId.get(item.variantId)!; return { ...item, lineTotal: centsToMoney(moneyToCents(item.price) * item.quantity), categoryId: variant.product.categoryId, categoryName: variant.product.category.name }; }),
    subtotal: totals.subtotal, discountPrice: totals.discountPrice, shippingPrice: totals.shippingPrice, taxPrice: totals.taxPrice,
    totalPrice: totals.totalPrice, currency: totals.currency, couponCode: totals.couponCode,
    couponId: coupon?.id ?? null, couponUsedCount: coupon?.usedCount ?? null, changes,
  };
}
