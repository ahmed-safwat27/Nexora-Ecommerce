import { calculateCommerceSummary, FREE_SHIPPING_THRESHOLD_CENTS, STANDARD_SHIPPING_CENTS } from "@/lib/commerce/money";
export const SHIPPING_PRICE = (STANDARD_SHIPPING_CENTS / 100).toFixed(2);
export const FREE_SHIPPING_THRESHOLD = (FREE_SHIPPING_THRESHOLD_CENTS / 100).toFixed(2);
export const TAX_RATE = 0;
export function calculateCartTotals(items: Array<{ price: string; quantity: number }>) {
  const summary = calculateCommerceSummary(items.map((item) => ({ unitPrice: item.price, quantity: item.quantity })));
  return { itemsPrice: summary.subtotal, shippingPrice: summary.shippingPrice, taxPrice: summary.taxPrice, totalPrice: summary.totalPrice };
}

/** Cookie holding the guest cart identifier (server-issued, httpOnly). */
export const SESSION_CART_ID_COOKIE = "sessionCartId";
/** Short-lived cookie carrying cart change notices produced outside a cart read (e.g. at sign-in). */
export const CART_NOTICE_COOKIE = "cartNotice";
/** Exactly the shape of the identifiers this server issues for guests: `guest_<uuid>`. */
export const SESSION_CART_ID_PATTERN = /^guest_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Image used for a cart line whose product currently has no image (same value `addItemToCart` has always used). */
export const CART_PLACEHOLDER_IMAGE = "/images/placeholder.svg";

