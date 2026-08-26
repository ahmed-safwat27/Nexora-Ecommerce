"use server";

import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { reportServerError } from "@/lib/observability";
import { calculateCommerceSummary, type CouponRule } from "@/lib/commerce/money";
import {
  cartSnapshotChanged,
  mergeCartItems,
  parseCartItems,
} from "@/lib/cart-utils";
import {
  addItemToCartSchema,
  cartVariantIdSchema,
  couponCodeSchema,
  updateCartItemSchema,
  type CartItem,
} from "@/lib/validators";

/** Cookie name for guest cart session ID */
const SESSION_CART_ID_COOKIE = "sessionCartId";

/** Generate a unique session cart ID for guest users */
function generateSessionCartId(): string {
  return `guest_${randomUUID()}`;
}

/** Stop an authenticated cart from remaining addressable as a guest cart. */
async function clearSessionCartId(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(SESSION_CART_ID_COOKIE);
}

/** Get or create session cart ID from cookies */
async function getSessionCartId(): Promise<string> {
  const cookieStore = await cookies();
  let sessionCartId = cookieStore.get(SESSION_CART_ID_COOKIE)?.value;

  if (!sessionCartId) {
    sessionCartId = generateSessionCartId();
    // Set cookie for 30 days
    cookieStore.set(SESSION_CART_ID_COOKIE, sessionCartId, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: 60 * 60 * 24 * 30, // 30 days
      path: "/",
    });
  }

  return sessionCartId;
}

/** Get the current authenticated user */
async function getCurrentUser() {
  const session = await auth();
  return session?.user ?? null;
}

/** Resolve cart ownership without issuing a guest cookie to signed-in users. */
async function getCartOwner() {
  const user = await getCurrentUser();

  return {
    user,
    sessionCartId: user ? null : await getSessionCartId(),
  };
}

/** Find or create cart for the current user/session */
async function findOrCreateCart(sessionCartId: string, userId?: string | null) {
  const where = userId
    ? { userId }
    : { sessionCartId };

  const existingCart = await prisma.cart.findUnique({ where });
  if (existingCart) {
    return existingCart;
  }

  try {
    return await prisma.cart.create({
      data: {
        sessionCartId,
        userId: userId ?? null,
        items: [],
        itemsPrice: "0.00",
        totalPrice: "0.00",
        shippingPrice: "0.00",
        taxPrice: "0.00",
      },
    });
  } catch (error) {
    // Another request may have created the same user's/session's cart
    // between the lookup and create. Re-read the canonical cart.
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "P2002"
    ) {
      const createdCart = await prisma.cart.findUnique({ where });
      if (createdCart) {
        return createdCart;
      }
    }

    throw error;
  }
}

/** Build a cart item from authoritative product and variant data. */
async function buildCartItem(productId: string, variantId: string, quantity: number): Promise<{ success: boolean; item?: CartItem; error?: string }> {
  const variant = await prisma.productVariant.findFirst({
    where: { id: variantId, productId, status: "ACTIVE", product: { status: "ACTIVE" } },
    select: { id: true, sku: true, name: true, price: true, stock: true, product: { select: { id: true, name: true, slug: true, productImages: { orderBy: { position: "asc" }, take: 1, select: { url: true } } } } },
  });
  if (!variant) return { success: false, error: "The selected variant is unavailable" };
  if (variant.stock <= 0) return { success: false, error: "The selected variant is out of stock" };
  if (quantity > variant.stock) return { success: false, error: `Only ${variant.stock} item(s) available in stock` };
  return { success: true, item: {
    productId: variant.product.id, variantId: variant.id, sku: variant.sku, variantName: variant.name,
    name: variant.product.name, slug: variant.product.slug, image: variant.product.productImages[0]?.url ?? "/images/placeholder.jpg",
    price: variant.price.toString(), quantity,
  } };
}

/** Recalculate cart totals and validate exact sellable variants. */
async function recalculateCart(items: CartItem[], couponCode?: string | null) {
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
      product: { select: { status: true } },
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
    if (item.price !== currentPrice) errors.push(`${item.name} · ${variant.name} changed from ${item.price} to ${currentPrice}.`);
    const updatedItem = { ...item, price: currentPrice, sku: variant.sku, variantName: variant.name };
    if (item.quantity > variant.stock) { updatedItem.quantity = variant.stock; errors.push(`${item.name} quantity reduced to ${variant.stock}`); }
    validItems.push(updatedItem);
  }
  const coupon = couponCode ? await prisma.coupon.findUnique({ where: { code: couponCode } }) : null;
  const rule: CouponRule | null = coupon ? { ...coupon, value: coupon.value.toString(), minimumSubtotal: coupon.minimumSubtotal.toString() } : null;
  const summary = calculateCommerceSummary(validItems.map((item) => ({ unitPrice: item.price, quantity: item.quantity })), rule);
  return { validItems, itemsPrice: summary.subtotal, discountPrice: summary.discountPrice, shippingPrice: summary.shippingPrice, taxPrice: summary.taxPrice, totalPrice: summary.totalPrice, currency: summary.currency, couponCode: summary.couponCode, couponError: couponCode ? summary.couponError ?? (coupon ? null : "This coupon does not exist.") : null, errors };
}

export type CartActionResult = {
  success: boolean;
  message?: string;
  errors?: string[];
  cart?: {
    items: CartItem[];
    itemsPrice: string;
    shippingPrice: string;
    taxPrice: string;
    totalPrice: string;
    discountPrice: string;
    currency: string;
    couponCode: string | null;
  };
};

type CartTotals = NonNullable<CartActionResult["cart"]>;

/**
 * Persist a cart snapshot only if nobody has changed it since it was read.
 * This prevents concurrent tabs/requests from silently overwriting each other.
 */
async function persistCartRevision(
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

const CART_CONFLICT_MESSAGE =
  "Your cart changed in another request. Please review it and try again.";

/**
 * Add an item to the cart.
 * Only accepts productId and quantity from client.
 * All other product data is fetched from the database.
 */
export async function addItemToCart(
  data: { productId: string; variantId: string; quantity: number }
): Promise<CartActionResult> {
  try {
    const parsed = addItemToCartSchema.safeParse(data);
    if (!parsed.success) {
      return { success: false, message: "Invalid cart item data" };
    }

    const { productId, variantId, quantity } = parsed.data;

    const { sessionCartId, user } = await getCartOwner();

    // Build cart item with authoritative product data
    const buildResult = await buildCartItem(productId, variantId, quantity);
    if (!buildResult.success) {
      return { success: false, message: buildResult.error };
    }

    const newItem = buildResult.item!;

    // Find or create cart
    const cart = await findOrCreateCart(
      sessionCartId ?? `user_${randomUUID()}`,
      user?.id,
    );

    // Parse existing items
    const existingItems: CartItem[] = parseCartItems(cart.items);

    // Check if item already exists - merge quantities
    const existingIndex = existingItems.findIndex(
      (item) => item.variantId === newItem.variantId
    );

    let updatedItems: CartItem[];
    if (existingIndex >= 0) {
      // Item exists - merge quantities
      const existingItem = existingItems[existingIndex];
      const mergedQuantity = existingItem.quantity + newItem.quantity;

      // Verify merged quantity against stock
      const product = await prisma.productVariant.findUnique({
        where: { id: variantId },
        select: { stock: true },
      });

      if (product && mergedQuantity > product.stock) {
        return {
          success: false,
          message: `Cannot add more. Only ${product.stock} item(s) available in total`,
        };
      }

      updatedItems = [...existingItems];
      updatedItems[existingIndex] = {
        ...existingItem,
        quantity: mergedQuantity,
      };
    } else {
      // New item - add to cart
      updatedItems = [...existingItems, newItem];
    }

    // Recalculate totals with authoritative data
    const recalculated = await recalculateCart(updatedItems, cart.couponCode);

    const nextCart = {
      items: recalculated.validItems,
      itemsPrice: recalculated.itemsPrice,
      shippingPrice: recalculated.shippingPrice,
      taxPrice: recalculated.taxPrice,
      totalPrice: recalculated.totalPrice,
      discountPrice: recalculated.discountPrice,
      currency: recalculated.currency,
      couponCode: recalculated.couponCode,
    };
    if (!(await persistCartRevision(cart.id, cart.version, nextCart))) {
      return { success: false, message: CART_CONFLICT_MESSAGE };
    }

    return {
      success: true,
      message: "Item added to cart",
      cart: nextCart,
    };
  } catch (error) {
    reportServerError("commerce.cart_add_failed", {}, error);
    return {
      success: false,
      message: "Unable to add item to cart. Please try again.",
    };
  }
}

/**
 * Get the current user's/guest's cart.
 */
export async function getCart(): Promise<CartActionResult> {
  try {
    const { sessionCartId, user } = await getCartOwner();

    // Find cart for authenticated user or guest
    const cart = await prisma.cart.findUnique({
      where: user?.id
        ? { userId: user.id }
        : { sessionCartId: sessionCartId! },
    });

    if (!cart) {
      // Return empty cart
      return {
        success: true,
        cart: {
          items: [],
          itemsPrice: "0.00",
          shippingPrice: "0.00",
          taxPrice: "0.00",
          totalPrice: "0.00",
          discountPrice: "0.00",
          currency: "EGP",
          couponCode: null,
        },
      };
    }

    // Recalculate to ensure prices and stock are current
    const items: CartItem[] = parseCartItems(cart.items);
    const recalculated = await recalculateCart(items, cart.couponCode);
    const nextCart = {
      items: recalculated.validItems,
      itemsPrice: recalculated.itemsPrice,
      shippingPrice: recalculated.shippingPrice,
      taxPrice: recalculated.taxPrice,
      totalPrice: recalculated.totalPrice,
      discountPrice: recalculated.discountPrice,
      currency: recalculated.currency,
      couponCode: recalculated.couponCode,
    };

    // Persist authoritative stock, prices, and totals only when they changed.
    if (
      cartSnapshotChanged(
        cart.items,
        {
          itemsPrice: cart.itemsPrice.toString(),
          shippingPrice: cart.shippingPrice.toString(),
          taxPrice: cart.taxPrice.toString(),
          totalPrice: cart.totalPrice.toString(),
          discountPrice: cart.discountPrice.toString(),
          currency: cart.currency,
          couponCode: cart.couponCode,
        },
        nextCart,
      )
    ) {
      await persistCartRevision(cart.id, cart.version, nextCart);
    }

    return {
      success: true,
      cart: nextCart,
      errors: [...recalculated.errors, ...(recalculated.couponError ? [recalculated.couponError] : [])],
    };
  } catch (error) {
    reportServerError("commerce.cart_read_failed", {}, error);
    return {
      success: false,
      message: "Unable to retrieve cart. Please try again.",
    };
  }
}

/**
 * Update quantity of a cart item.
 */
export async function updateCartItem(
  variantId: string,
  quantity: number
): Promise<CartActionResult> {
  try {
    const parsed = updateCartItemSchema.safeParse({ variantId, quantity });
    if (!parsed.success) {
      return { success: false, message: "Invalid cart item data" };
    }

    const { sessionCartId, user } = await getCartOwner();

    // Find cart
    const cart = await prisma.cart.findUnique({
      where: user?.id
        ? { userId: user.id }
        : { sessionCartId: sessionCartId! },
    });

    if (!cart) {
      return { success: false, message: "Cart not found" };
    }

    const items: CartItem[] = parseCartItems(cart.items);
    const itemIndex = items.findIndex((item) => item.variantId === variantId);

    if (itemIndex < 0) {
      return { success: false, message: "Item not found in cart" };
    }

    // Verify product and stock
    const product = await prisma.productVariant.findUnique({
      where: { id: variantId },
      select: { stock: true, price: true, name: true, status: true, product: { select: { status: true } } },
    });

    if (!product || product.status !== "ACTIVE" || product.product.status !== "ACTIVE") {
      return { success: false, message: "Product no longer available" };
    }

    if (product.stock <= 0) {
      return { success: false, message: "Product is out of stock" };
    }

    if (quantity > product.stock) {
      return {
        success: false,
        message: `Only ${product.stock} item(s) available in stock`,
      };
    }

    // Update item with authoritative price
    const updatedItems = [...items];
    updatedItems[itemIndex] = {
      ...updatedItems[itemIndex],
      quantity,
      price: product.price.toString(),
    };

    // Recalculate totals
    const recalculated = await recalculateCart(updatedItems, cart.couponCode);

    const nextCart = {
      items: recalculated.validItems,
      itemsPrice: recalculated.itemsPrice,
      shippingPrice: recalculated.shippingPrice,
      taxPrice: recalculated.taxPrice,
      totalPrice: recalculated.totalPrice,
      discountPrice: recalculated.discountPrice,
      currency: recalculated.currency,
      couponCode: recalculated.couponCode,
    };
    if (!(await persistCartRevision(cart.id, cart.version, nextCart))) {
      return { success: false, message: CART_CONFLICT_MESSAGE };
    }

    return {
      success: true,
      message: "Cart updated",
      cart: nextCart,
    };
  } catch (error) {
    reportServerError("commerce.cart_update_failed", {}, error);
    return {
      success: false,
      message: "Unable to update cart. Please try again.",
    };
  }
}

/**
 * Remove an item from the cart.
 */
export async function removeCartItem(variantId: string): Promise<CartActionResult> {
  try {
    const parsed = cartVariantIdSchema.safeParse(variantId);
    if (!parsed.success) {
      return { success: false, message: "Invalid product ID" };
    }

    const { sessionCartId, user } = await getCartOwner();

    // Find cart
    const cart = await prisma.cart.findUnique({
      where: user?.id
        ? { userId: user.id }
        : { sessionCartId: sessionCartId! },
    });

    if (!cart) {
      return { success: false, message: "Cart not found" };
    }

    const items: CartItem[] = parseCartItems(cart.items);
    if (!items.some((item) => item.variantId === variantId)) {
      return { success: false, message: "Item not found in cart" };
    }

    const updatedItems = items.filter((item) => item.variantId !== variantId);

    // Recalculate totals
    const recalculated = await recalculateCart(updatedItems, cart.couponCode);

    const nextCart = {
      items: recalculated.validItems,
      itemsPrice: recalculated.itemsPrice,
      shippingPrice: recalculated.shippingPrice,
      taxPrice: recalculated.taxPrice,
      totalPrice: recalculated.totalPrice,
      discountPrice: recalculated.discountPrice,
      currency: recalculated.currency,
      couponCode: recalculated.couponCode,
    };
    if (!(await persistCartRevision(cart.id, cart.version, nextCart))) {
      return { success: false, message: CART_CONFLICT_MESSAGE };
    }

    return {
      success: true,
      message: "Item removed from cart",
      cart: nextCart,
    };
  } catch (error) {
    reportServerError("commerce.cart_remove_failed", {}, error);
    return {
      success: false,
      message: "Unable to remove item. Please try again.",
    };
  }
}

/** Apply a coupon to the current cart using server-owned coupon rules. */
export async function applyCouponToCart(code: string): Promise<CartActionResult> {
  const parsed = couponCodeSchema.safeParse(code);
  if (!parsed.success) return { success: false, message: "Enter a valid coupon code." };
  try {
    const { sessionCartId, user } = await getCartOwner();
    const cart = await prisma.cart.findUnique({ where: user?.id ? { userId: user.id } : { sessionCartId: sessionCartId! } });
    if (!cart || parseCartItems(cart.items).length === 0) return { success: false, message: "Add an item before applying a coupon." };
    const recalculated = await recalculateCart(parseCartItems(cart.items), parsed.data);
    if (recalculated.couponError) return { success: false, message: recalculated.couponError };
    const nextCart = { items: recalculated.validItems, itemsPrice: recalculated.itemsPrice, discountPrice: recalculated.discountPrice, shippingPrice: recalculated.shippingPrice, taxPrice: recalculated.taxPrice, totalPrice: recalculated.totalPrice, currency: recalculated.currency, couponCode: recalculated.couponCode };
    if (!(await persistCartRevision(cart.id, cart.version, nextCart))) return { success: false, message: CART_CONFLICT_MESSAGE };
    return { success: true, message: `${parsed.data} applied.`, cart: nextCart };
  } catch (error) {
    reportServerError("commerce.coupon.apply_failed", {}, error);
    return { success: false, message: "Unable to apply this coupon right now." };
  }
}

/** Remove a coupon without changing cart items. */
export async function removeCouponFromCart(): Promise<CartActionResult> {
  try {
    const { sessionCartId, user } = await getCartOwner();
    const cart = await prisma.cart.findUnique({ where: user?.id ? { userId: user.id } : { sessionCartId: sessionCartId! } });
    if (!cart) return { success: false, message: "Cart not found." };
    const recalculated = await recalculateCart(parseCartItems(cart.items), null);
    const nextCart = { items: recalculated.validItems, itemsPrice: recalculated.itemsPrice, discountPrice: recalculated.discountPrice, shippingPrice: recalculated.shippingPrice, taxPrice: recalculated.taxPrice, totalPrice: recalculated.totalPrice, currency: recalculated.currency, couponCode: null };
    if (!(await persistCartRevision(cart.id, cart.version, nextCart))) return { success: false, message: CART_CONFLICT_MESSAGE };
    return { success: true, message: "Coupon removed.", cart: nextCart };
  } catch (error) {
    reportServerError("commerce.coupon.remove_failed", {}, error);
    return { success: false, message: "Unable to remove the coupon right now." };
  }
}

/**
 * Clear the entire cart.
 */
export async function clearCart(): Promise<CartActionResult> {
  try {
    const { sessionCartId, user } = await getCartOwner();

    // Find cart
    const cart = await prisma.cart.findUnique({
      where: user?.id
        ? { userId: user.id }
        : { sessionCartId: sessionCartId! },
    });

    if (!cart) {
      return {
        success: true,
        message: "Cart is already empty",
        cart: {
          items: [],
          itemsPrice: "0.00",
          shippingPrice: "0.00",
          taxPrice: "0.00",
          totalPrice: "0.00",
          discountPrice: "0.00",
          currency: "EGP",
          couponCode: null,
        },
      };
    }

    const emptyCart = {
      items: [],
      itemsPrice: "0.00",
      shippingPrice: "0.00",
      taxPrice: "0.00",
      totalPrice: "0.00",
      discountPrice: "0.00",
      currency: "EGP",
      couponCode: null,
    };
    if (!(await persistCartRevision(cart.id, cart.version, emptyCart))) {
      return { success: false, message: CART_CONFLICT_MESSAGE };
    }

    return {
      success: true,
      message: "Cart cleared",
      cart: emptyCart,
    };
  } catch (error) {
    reportServerError("commerce.cart_clear_failed", {}, error);
    return {
      success: false,
      message: "Unable to clear cart. Please try again.",
    };
  }
}

/**
 * Handle cart merging when a guest user signs in.
 * Called after successful authentication.
 */
export async function mergeGuestCartIntoUserCart(userId: string): Promise<void> {
  try {
    const sessionCartId = await getSessionCartId();

    // Find guest cart
    const guestCart = await prisma.cart.findUnique({
      where: { sessionCartId },
    });

    const guestItems = parseCartItems(guestCart?.items);

    if (!guestCart || guestItems.length === 0) {
      // No guest cart or empty - nothing to merge
      return;
    }

    // Find or create user cart
    const userCart = await prisma.cart.findUnique({
      where: { userId },
    });

    if (!userCart) {
      // User has no cart - simply transfer guest cart
      const transferred = await prisma.cart.updateMany({
        where: { id: guestCart.id, version: guestCart.version },
        data: {
          userId,
          // The cookie is deleted below. Give the authenticated cart a fresh,
          // unissued identity so the old guest identifier cannot address it.
          sessionCartId: `user_${randomUUID()}`,
          version: { increment: 1 },
        },
      });
      if (transferred.count !== 1) {
        throw new Error(CART_CONFLICT_MESSAGE);
      }
      await clearSessionCartId();
      return;
    }

    // Both carts exist - merge them
    const userItems: CartItem[] = parseCartItems(userCart.items);
    const mergedItems = mergeCartItems(userItems, guestItems);

    // Recalculate with stock validation
    const recalculated = await recalculateCart(mergedItems, userCart.couponCode);

    // Update the user cart and remove the guest cart atomically so we
    // cannot leave two carts behind if either database write fails.
    await prisma.$transaction(async (tx) => {
      const updated = await tx.cart.updateMany({
        where: { id: userCart.id, version: userCart.version },
        data: {
          items: recalculated.validItems as unknown as object[],
          itemsPrice: recalculated.itemsPrice,
          shippingPrice: recalculated.shippingPrice,
          taxPrice: recalculated.taxPrice,
          totalPrice: recalculated.totalPrice,
          discountPrice: recalculated.discountPrice,
          currency: recalculated.currency,
          couponCode: recalculated.couponCode,
          version: { increment: 1 },
        },
      });
      const deleted = await tx.cart.deleteMany({
        where: { id: guestCart.id, version: guestCart.version },
      });

      if (updated.count !== 1 || deleted.count !== 1) {
        throw new Error(CART_CONFLICT_MESSAGE);
      }
    });
    await clearSessionCartId();
  } catch (error) {
    reportServerError("commerce.cart_merge_failed", { userId }, error);
    // Don't throw - cart merge failure shouldn't break sign-in
  }
}
