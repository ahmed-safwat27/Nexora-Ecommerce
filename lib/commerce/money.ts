export const COMMERCE_CURRENCY = "EGP" as const;
export const STANDARD_SHIPPING_CENTS = 7500;
export const FREE_SHIPPING_THRESHOLD_CENTS = 150000;

export type MoneySummary = {
  currency: typeof COMMERCE_CURRENCY;
  subtotal: string;
  discountPrice: string;
  shippingPrice: string;
  taxPrice: string;
  totalPrice: string;
};

export type CouponRule = {
  code: string;
  type: "PERCENTAGE" | "FIXED";
  value: string;
  minimumSubtotal: string;
  startsAt: Date | null;
  expiresAt: Date | null;
  usageLimit: number | null;
  usedCount: number;
  isActive: boolean;
};

export function moneyToCents(value: string): number {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) throw new Error("Invalid money value");
  const [whole, fraction = ""] = value.split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(cents)) throw new Error("Money value is too large");
  return cents;
}

export function centsToMoney(cents: number): string {
  if (!Number.isSafeInteger(cents) || cents < 0) throw new Error("Invalid cent value");
  return `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
}

export function calculateSubtotal(items: ReadonlyArray<{ unitPrice: string; quantity: number }>): number {
  return items.reduce((total, item) => {
    if (!Number.isInteger(item.quantity) || item.quantity <= 0) throw new Error("Quantity must be a positive integer");
    return total + moneyToCents(item.unitPrice) * item.quantity;
  }, 0);
}

export function validateCoupon(rule: CouponRule | null, subtotalCents: number, now = new Date()): { valid: true; discountCents: number; code: string } | { valid: false; reason: string } {
  if (!rule) return { valid: false, reason: "This coupon does not exist." };
  if (!rule.isActive) return { valid: false, reason: "This coupon is inactive." };
  if (rule.startsAt && rule.startsAt > now) return { valid: false, reason: "This coupon is not active yet." };
  if (rule.expiresAt && rule.expiresAt <= now) return { valid: false, reason: "This coupon has expired." };
  if (rule.usageLimit !== null && rule.usedCount >= rule.usageLimit) return { valid: false, reason: "This coupon has reached its usage limit." };
  if (subtotalCents < moneyToCents(rule.minimumSubtotal)) return { valid: false, reason: `This coupon requires a minimum subtotal of ${rule.minimumSubtotal}.` };
  const raw = rule.type === "PERCENTAGE"
    ? Math.round(subtotalCents * moneyToCents(rule.value) / 10000)
    : moneyToCents(rule.value);
  return { valid: true, discountCents: Math.min(subtotalCents, raw), code: rule.code };
}

export function calculateCommerceSummary(items: ReadonlyArray<{ unitPrice: string; quantity: number }>, coupon: CouponRule | null = null, now = new Date()): MoneySummary & { couponCode: string | null; couponError: string | null } {
  const subtotalCents = calculateSubtotal(items);
  const couponResult = coupon ? validateCoupon(coupon, subtotalCents, now) : null;
  const discountCents = couponResult?.valid ? couponResult.discountCents : 0;
  const discountedSubtotal = subtotalCents - discountCents;
  const shippingCents = subtotalCents === 0 || discountedSubtotal >= FREE_SHIPPING_THRESHOLD_CENTS ? 0 : STANDARD_SHIPPING_CENTS;
  // Nexora has no configured jurisdictional tax policy yet. Keep tax explicit at zero until one is defined.
  const taxCents = 0;
  return {
    currency: COMMERCE_CURRENCY,
    subtotal: centsToMoney(subtotalCents),
    discountPrice: centsToMoney(discountCents),
    shippingPrice: centsToMoney(shippingCents),
    taxPrice: centsToMoney(taxCents),
    totalPrice: centsToMoney(discountedSubtotal + shippingCents + taxCents),
    couponCode: couponResult?.valid ? couponResult.code : null,
    couponError: couponResult && !couponResult.valid ? couponResult.reason : null,
  };
}
