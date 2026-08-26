import { calculateCommerceSummary, FREE_SHIPPING_THRESHOLD_CENTS, STANDARD_SHIPPING_CENTS } from "@/lib/commerce/money";
export const SHIPPING_PRICE = (STANDARD_SHIPPING_CENTS / 100).toFixed(2);
export const FREE_SHIPPING_THRESHOLD = (FREE_SHIPPING_THRESHOLD_CENTS / 100).toFixed(2);
export const TAX_RATE = 0;
export function calculateCartTotals(items: Array<{ price: string; quantity: number }>) {
  const summary = calculateCommerceSummary(items.map((item) => ({ unitPrice: item.price, quantity: item.quantity })));
  return { itemsPrice: summary.subtotal, shippingPrice: summary.shippingPrice, taxPrice: summary.taxPrice, totalPrice: summary.totalPrice };
}
