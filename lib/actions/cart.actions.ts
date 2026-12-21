"use server";

import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { reportServerError } from "@/lib/observability";
import { readCartCount } from "@/lib/cart-count";
import { cartSnapshotChanged, decodeCartNotices, isValidSessionCartId, parseStoredCartItems } from "@/lib/cart-utils";
import { persistCartRevision, recalculateCart, type CartTotals } from "@/lib/cart-core";
import { issueGuestCartCookie, mergeGuestCartFromCookie } from "@/lib/cart-merge";
import { CART_NOTICE_COOKIE, CART_PLACEHOLDER_IMAGE, SESSION_CART_ID_COOKIE } from "@/lib/constants/cart";
import {
  addItemToCartSchema,
  cartVariantIdSchema,
  couponCodeSchema,
  updateCartItemSchema,
  type CartItem,
} from "@/lib/validators";

/** Get or create session cart ID from cookies */
async function getSessionCartId(): Promise<string> {
  const cookieStore = await cookies();
  const existing = cookieStore.get(SESSION_CART_ID_COOKIE)?.value;
  // The cookie is client-controlled: only accept an identifier shaped like the
  // ones this server issues. Anything else is replaced with a fresh one.
  return isValidSessionCartId(existing) ? existing : issueGuestCartCookie();
}

/** Get the current authenticated user */
async function getCurrentUser() {
  const session = await auth();
  return session?.user ?? null;
}

/** Resolve cart ownership without issuing a guest cookie to signed-in users. */
async function getCartOwner() {
  const user = await getCurrentUser();

  if (user?.id) {
    // A signed-in browser that still carries a guest cart cookie means the
    // sign-in merge did not complete (or the cart was created afterwards).
    // Retry it here; it is idempotent, never throws, and is a no-op without
    // the cookie. The user id comes from the trusted session.
    await mergeGuestCartFromCookie(user.id);
  }

  return {
    user,
    sessionCartId: user ? null : await getSessionCartId(),
  };
}

/** Find or create cart for the current user/session */
async function findOrCreateCart(sessionCartId: string, userId?: string | null) {
  const where = userId
    ? { userId }
    : { sessionCartId, AND: { userId: null } };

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
    name: variant.product.name, slug: variant.product.slug, image: variant.product.productImages[0]?.url ?? CART_PLACEHOLDER_IMAGE,
    price: variant.price.toString(), quantity,
  } };
}

export type CartActionResult = {
  success: boolean;
  message?: string;
  errors?: string[];
  cart?: CartTotals;
};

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
    const existingItems: CartItem[] = parseStoredCartItems(cart.items);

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
type CartRow = NonNullable<Awaited<ReturnType<typeof prisma.cart.findUnique>>>;

/** Recalculate a stored cart against authoritative data without writing anything. */
async function reconcileCart(cart: CartRow) {
  const recalculated = await recalculateCart(parseStoredCartItems(cart.items), cart.couponCode);
  const nextCart: CartTotals = {
    items: recalculated.validItems,
    itemsPrice: recalculated.itemsPrice,
    shippingPrice: recalculated.shippingPrice,
    taxPrice: recalculated.taxPrice,
    totalPrice: recalculated.totalPrice,
    discountPrice: recalculated.discountPrice,
    currency: recalculated.currency,
    couponCode: recalculated.couponCode,
  };
  // Prisma Decimals stringify without trailing zeros ("275", "275.5") while the
  // calculator always emits two decimals ("275.00"). Compare like with like, or
  // every read looks "changed" and writes (and bumps version) for nothing.
  const changed = cartSnapshotChanged(
    cart.items,
    {
      itemsPrice: cart.itemsPrice.toFixed(2),
      shippingPrice: cart.shippingPrice.toFixed(2),
      taxPrice: cart.taxPrice.toFixed(2),
      totalPrice: cart.totalPrice.toFixed(2),
      discountPrice: cart.discountPrice.toFixed(2),
      currency: cart.currency,
      couponCode: cart.couponCode,
    },
    nextCart,
  );
  const errors = [...recalculated.errors, ...(recalculated.couponError ? [recalculated.couponError] : [])];
  return { nextCart, changed, errors };
}

/** Consume (read and delete) change notices left by the sign-in cart merge. */
async function takeCartNotices(): Promise<string[]> {
  const cookieStore = await cookies();
  const raw = cookieStore.get(CART_NOTICE_COOKIE)?.value;
  if (raw === undefined) return [];
  cookieStore.delete(CART_NOTICE_COOKIE);
  return decodeCartNotices(raw);
}

export async function getCart(): Promise<CartActionResult> {
  try {
    const { sessionCartId, user } = await getCartOwner();
    const where = user?.id ? { userId: user.id } : { sessionCartId: sessionCartId!, AND: { userId: null } };
    const notices = await takeCartNotices();

    const cart = await prisma.cart.findUnique({ where });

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
        ...(notices.length > 0 ? { errors: notices } : {}),
      };
    }

    // Recalculate to ensure prices and stock are current
    const reconciled = await reconcileCart(cart);
    const { changed } = reconciled;
    let { nextCart, errors } = reconciled;

    // Persist authoritative stock, prices, and totals only when they changed,
    // and only if nobody else changed the cart since we read it.
    if (changed && !(await persistCartRevision(cart.id, cart.version, nextCart))) {
      // Someone else wrote the cart in between. Never overwrite their change
      // with our stale snapshot: show the latest stored cart instead (read-only,
      // no retry loop; the next read reconciles it if it still needs it).
      const latest = await prisma.cart.findUnique({ where });
      if (latest) ({ nextCart, errors } = await reconcileCart(latest));
    }

    return {
      success: true,
      cart: nextCart,
      errors: [...notices, ...errors],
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
        : { sessionCartId: sessionCartId!, AND: { userId: null } },
    });

    if (!cart) {
      return { success: false, message: "Cart not found" };
    }

    const items: CartItem[] = parseStoredCartItems(cart.items);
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
        : { sessionCartId: sessionCartId!, AND: { userId: null } },
    });

    if (!cart) {
      return { success: false, message: "Cart not found" };
    }

    const items: CartItem[] = parseStoredCartItems(cart.items);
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
    const cart = await prisma.cart.findUnique({ where: user?.id ? { userId: user.id } : { sessionCartId: sessionCartId!, AND: { userId: null } } });
    if (!cart || parseStoredCartItems(cart.items).length === 0) return { success: false, message: "Add an item before applying a coupon." };
    const recalculated = await recalculateCart(parseStoredCartItems(cart.items), parsed.data);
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
    const cart = await prisma.cart.findUnique({ where: user?.id ? { userId: user.id } : { sessionCartId: sessionCartId!, AND: { userId: null } } });
    if (!cart) return { success: false, message: "Cart not found." };
    const recalculated = await recalculateCart(parseStoredCartItems(cart.items), null);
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
        : { sessionCartId: sessionCartId!, AND: { userId: null } },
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
 * Total units in the caller's cart, for the header badge. Strictly read-only:
 * one indexed lookup selecting only `items`, no reconciliation, no guest-cart
 * merge and no cookie is issued or changed. A guest without a valid cart
 * cookie costs no query at all. Never throws; any failure shows no badge.
 */
export async function getCartItemCount(): Promise<number> {
  try {
    const user = await getCurrentUser();
    const guestCookie = user?.id ? null : (await cookies()).get(SESSION_CART_ID_COOKIE)?.value;
    return await readCartCount(
      (where) => prisma.cart.findUnique({ where, select: { items: true } }),
      user?.id,
      guestCookie,
    );
  } catch (error) {
    // Framework control-flow signals (dynamic rendering, redirects, not-found) must not be swallowed.
    unstable_rethrow(error);
    reportServerError("commerce.cart_count_failed", {}, error);
    return 0;
  }
}
