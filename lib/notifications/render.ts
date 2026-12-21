import type { NotificationType } from "@/lib/generated/prisma/enums";
import { enumLabel } from "@/lib/enum-labels";
import { formatMoney, formatNumber, isolateLtr } from "@/lib/format";
import { formatMessage, getIntlLocale, getTranslations, type Locale } from "@/lib/i18n";
import { isUuid, notificationSeverity, parseStoredParams, type NotificationSeverity } from "./definitions";
import { NOTIFICATION_AUDIENCES, type NotificationAudienceName } from "./constants";

/**
 * Deterministic, localized rendering of a notification (Phase 7).
 *
 * The stored row is `type` + typed `params`; text is produced here, per viewer language, from the dictionaries. No part of the
 * text comes from a model or from free text: only fixed templates filled with validated parameters. Money, numbers and the
 * order number go through the same locale helpers as the rest of the storefront, so Arabic shows Arabic-Indic digits and an
 * order number stays left-to-right inside right-to-left text.
 */

export type RenderableNotification = {
  type: NotificationType;
  audience: NotificationAudienceName;
  params: unknown;
  resourceType: "ORDER" | "PRODUCT_VARIANT" | "RECONCILIATION_CASE" | "SUPPORT_CONVERSATION";
  resourceId: string;
  /** Canonical English snapshot, used only if the parameters cannot be understood by this version of the application. */
  title: string;
  message: string;
};

export type RenderedContent = { title: string; message: string; severity: NotificationSeverity };

/** Renders title and message. Never throws: an unreadable row degrades to its stored English snapshot. */
export function renderNotificationContent(locale: Locale, notification: RenderableNotification): RenderedContent {
  const t = getTranslations(locale);
  const parsed = notification.params;
  const fallback: RenderedContent = { title: notification.title, message: notification.message, severity: "info" };
  const order = (value: string) => isolateLtr(value);
  const amount = (value: string, currency: string) => formatMoney(locale, value, currency);

  switch (notification.type) {
    case "NEW_ORDER": {
      const p = parseStoredParams("NEW_ORDER", parsed);
      return p ? { title: t.notifNewOrderTitle, message: formatMessage(t.notifNewOrderBody, { order: order(p.orderNumber), amount: amount(p.amount, p.currency) }), severity: "info" } : fallback;
    }
    case "ORDER_PLACED": {
      const p = parseStoredParams("ORDER_PLACED", parsed);
      if (!p) return fallback;
      const body = p.paymentMethod === "COD" ? t.notifOrderPlacedCodBody : t.notifOrderPlacedOnlineBody;
      return { title: t.notifOrderPlacedTitle, message: formatMessage(body, { order: order(p.orderNumber), amount: amount(p.amount, p.currency) }), severity: "info" };
    }
    case "ORDER_STATUS_CHANGED": {
      const p = parseStoredParams("ORDER_STATUS_CHANGED", parsed);
      if (!p) return fallback;
      const copy = {
        CONFIRMED: [t.notifStatusConfirmedTitle, t.notifStatusConfirmedBody], PROCESSING: [t.notifStatusProcessingTitle, t.notifStatusProcessingBody],
        SHIPPED: [t.notifStatusShippedTitle, t.notifStatusShippedBody], DELIVERED: [t.notifStatusDeliveredTitle, t.notifStatusDeliveredBody],
        CANCELLED: [t.notifStatusCancelledTitle, t.notifStatusCancelledBody],
      }[p.status];
      return { title: copy[0], message: formatMessage(copy[1], { order: order(p.orderNumber) }), severity: notificationSeverity("ORDER_STATUS_CHANGED", p) };
    }
    case "PAYMENT_CONFIRMED": {
      const p = parseStoredParams("PAYMENT_CONFIRMED", parsed);
      if (!p) return fallback;
      const body = p.orderConfirmed ? t.notifPaymentConfirmedOrderBody : t.notifPaymentConfirmedBody;
      return { title: t.notifPaymentConfirmedTitle, message: formatMessage(body, { order: order(p.orderNumber), amount: amount(p.amount, p.currency) }), severity: "success" };
    }
    case "PAYMENT_FAILED": {
      const p = parseStoredParams("PAYMENT_FAILED", parsed);
      return p ? { title: t.notifPaymentFailedTitle, message: formatMessage(t.notifPaymentFailedBody, { order: order(p.orderNumber), amount: amount(p.amount, p.currency) }), severity: "critical" } : fallback;
    }
    case "PAYMENT_CANCELLED": {
      const p = parseStoredParams("PAYMENT_CANCELLED", parsed);
      return p ? { title: t.notifPaymentCancelledTitle, message: formatMessage(t.notifPaymentCancelledBody, { order: order(p.orderNumber) }), severity: "warning" } : fallback;
    }
    case "COD_COLLECTED": {
      const p = parseStoredParams("COD_COLLECTED", parsed);
      return p ? { title: t.notifCodCollectedTitle, message: formatMessage(t.notifCodCollectedBody, { order: order(p.orderNumber), amount: amount(p.amount, p.currency) }), severity: "success" } : fallback;
    }
    case "REFUND_RECORDED": {
      const p = parseStoredParams("REFUND_RECORDED", parsed);
      if (!p) return fallback;
      const body = p.fullyRefunded ? t.notifRefundRecordedFullBody : t.notifRefundRecordedBody;
      return { title: t.notifRefundRecordedTitle, message: formatMessage(body, { order: order(p.orderNumber), amount: amount(p.amount, p.currency) }), severity: "info" };
    }
    case "LOW_STOCK": {
      const p = parseStoredParams("LOW_STOCK", parsed);
      return p ? { title: t.notifLowStockTitle, message: formatMessage(t.notifLowStockBody, { product: p.productName, variant: p.variantName, sku: isolateLtr(p.sku), stock: formatNumber(locale, p.stock) }), severity: "warning" } : fallback;
    }
    case "OUT_OF_STOCK": {
      const p = parseStoredParams("OUT_OF_STOCK", parsed);
      return p ? { title: t.notifOutOfStockTitle, message: formatMessage(t.notifOutOfStockBody, { product: p.productName, variant: p.variantName, sku: isolateLtr(p.sku) }), severity: "critical" } : fallback;
    }
    case "RECONCILIATION_REQUIRED": {
      const p = parseStoredParams("RECONCILIATION_REQUIRED", parsed);
      if (!p) return fallback;
      const reason = t[`notifRecon${p.reason}` as const];
      const suffix = p.orderNumber ? ` ${formatMessage(t.notifReconOrderSuffix, { order: order(p.orderNumber) })}` : "";
      return { title: t.notifReconTitle, message: `${reason}${suffix}`, severity: notificationSeverity("RECONCILIATION_REQUIRED", p) };
    }
    case "SUPPORT_MESSAGE_RECEIVED": {
      const p = parseStoredParams("SUPPORT_MESSAGE_RECEIVED", parsed);
      if (!p) return fallback;
      const body = p.isNew ? t.notifSupportNewBody : t.notifSupportFollowUpBody;
      return { title: t.notifSupportMessageTitle, message: formatMessage(body, { category: enumLabel(locale, "supportCategory", p.category) }), severity: "info" };
    }
    case "SUPPORT_REPLY_RECEIVED": {
      const p = parseStoredParams("SUPPORT_REPLY_RECEIVED", parsed);
      return p ? { title: t.notifSupportReplyTitle, message: t.notifSupportReplyBody, severity: "info" } : fallback;
    }
    case "SUPPORT_STATUS_CHANGED": {
      const p = parseStoredParams("SUPPORT_STATUS_CHANGED", parsed);
      if (!p) return fallback;
      const body = { OPEN: t.notifSupportReopenedBody, RESOLVED: t.notifSupportResolvedBody, CLOSED: t.notifSupportClosedBody }[p.status];
      return { title: t.notifSupportStatusTitle, message: body, severity: notificationSeverity("SUPPORT_STATUS_CHANGED", p) };
    }
    default:
      return fallback;
  }
}

/**
 * The link of a notification, chosen from a CLOSED set of existing routes by audience and resource type. The target is never
 * stored and never taken from a client; a malformed resource id yields no link instead of a broken or attacker-chosen one.
 * Every route below exists and enforces its own authorization (order pages check the owner; /admin checks the role).
 */
export function notificationHref(notification: Pick<RenderableNotification, "audience" | "resourceType" | "resourceId" | "params">): string | null {
  if (!NOTIFICATION_AUDIENCES.includes(notification.audience) || !isUuid(notification.resourceId)) return null;
  const id = notification.resourceId.toLowerCase();
  if (notification.audience === "CUSTOMER") {
    if (notification.resourceType === "ORDER") return `/order/${id}`;
    // Phase 8: the conversation page checks that the conversation belongs to the signed-in customer.
    return notification.resourceType === "SUPPORT_CONVERSATION" ? `/account/support/${id}` : null;
  }
  switch (notification.resourceType) {
    case "SUPPORT_CONVERSATION": return `/admin/support/${id}`;
    case "ORDER": return `/admin/orders/${id}`;
    case "RECONCILIATION_CASE": return `/admin/payments/reconciliation/${id}`;
    case "PRODUCT_VARIANT": {
      const sku = typeof (notification.params as { sku?: unknown } | null)?.sku === "string" ? (notification.params as { sku: string }).sku : "";
      return sku ? `/admin/inventory?q=${encodeURIComponent(sku)}` : "/admin/inventory";
    }
    default: return null;
  }
}

/** Short relative timestamp ("Just now", "5 minutes ago") for notification lists. */
export function formatNotificationTime(isoDate: string, now: Date = new Date(), locale: Locale = "en"): string {
  const relativeTimeFormatter = new Intl.RelativeTimeFormat(getIntlLocale(locale), { numeric: "auto" });
  const diffMs = now.getTime() - new Date(isoDate).getTime();
  const diffMin = Math.round(diffMs / 60_000);
  if (diffMin < 1) return getTranslations(locale).justNow;
  if (diffMin < 60) return relativeTimeFormatter.format(-diffMin, "minute");
  const diffHour = Math.round(diffMin / 60);
  if (diffHour < 24) return relativeTimeFormatter.format(-diffHour, "hour");
  const diffDay = Math.round(diffHour / 24);
  return relativeTimeFormatter.format(-diffDay, "day");
}

/** What the list endpoints return and the UI shows. Contains no recipient id, no internal ids other than the notification's own. */
export type NotificationView = {
  id: string;
  type: NotificationType;
  title: string;
  message: string;
  severity: NotificationSeverity;
  href: string | null;
  isRead: boolean;
  createdAt: string;
};
