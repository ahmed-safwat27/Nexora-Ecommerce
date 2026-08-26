export const ORDER_STATUSES = ["PENDING", "CONFIRMED", "PROCESSING", "SHIPPED", "DELIVERED", "CANCELLED"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
const allowedTransitions: Record<OrderStatus, readonly OrderStatus[]> = {
  PENDING: ["CONFIRMED", "CANCELLED"], CONFIRMED: ["PROCESSING", "CANCELLED"], PROCESSING: ["SHIPPED", "CANCELLED"], SHIPPED: ["DELIVERED"], DELIVERED: [], CANCELLED: [],
};
export function canTransitionOrderStatus(current: OrderStatus, next: OrderStatus): boolean { return current === next || allowedTransitions[current].includes(next); }

export const PAYMENT_STATUSES = ["PENDING", "AUTHORIZED", "PAID", "FAILED", "CANCELLED", "REFUNDED", "PARTIALLY_REFUNDED"] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];
const paymentTransitions: Record<PaymentStatus, readonly PaymentStatus[]> = {
  PENDING: ["AUTHORIZED", "PAID", "FAILED", "CANCELLED"], AUTHORIZED: ["PAID", "FAILED", "CANCELLED"], PAID: ["REFUNDED", "PARTIALLY_REFUNDED"], FAILED: ["PENDING", "CANCELLED"], CANCELLED: [], REFUNDED: [], PARTIALLY_REFUNDED: ["REFUNDED"],
};
export function canTransitionPaymentStatus(current: PaymentStatus, next: PaymentStatus): boolean { return current === next || paymentTransitions[current].includes(next); }
