/**
 * Phase 8 support messaging.
 *
 * Kept intentionally minimal, matching lib/notifications.ts: pure functions
 * here are covered by unit tests without touching the database. Server
 * Actions and Route Handlers (lib/actions/support.actions.ts,
 * app/api/support/**) own everything that actually needs Prisma.
 */

/** Messages returned per page (initial load and each "load more" page). */
export const SUPPORT_MESSAGE_PAGE_SIZE = 20;

/** Conversations returned per page on the Admin support list. */
export const SUPPORT_CONVERSATION_PAGE_SIZE = 20;

/** Polling interval while a conversation is open (customer or Admin view). */
export const SUPPORT_POLL_INTERVAL_MS = 5_000;

/** Canonical support-hours policy used by both the UI and auto-replies. */
export const SUPPORT_AUTO_REPLY_HOURS = {
  en: "Monday to Friday, 9:00 AM–6:00 PM (EET)",
  ar: "من الاثنين إلى الجمعة، من 9:00 صباحًا إلى 6:00 مساءً (توقيت شرق أوروبا)",
} as const;

export type SupportMessagePreviewInput = {
  content: string;
};

/**
 * Single-line preview shown in the Admin conversation list. Collapses
 * whitespace/newlines and truncates so one long message can't blow out the
 * list row — the full message is only ever visible inside the conversation.
 */
export function buildMessagePreview(message: SupportMessagePreviewInput, maxLength = 120): string {
  const collapsed = message.content.replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxLength) return collapsed;
  return `${collapsed.slice(0, maxLength - 1).trimEnd()}…`;
}

export function buildAutoReplyMessage({
  customerName,
  conversationStatus,
  supportHours,
  locale = "en",
}: {
  customerName: string;
  conversationStatus?: "OPEN" | "CLOSED";
  supportHours?: string | Record<"en" | "ar", string>;
  locale?: "en" | "ar";
}): string {
  const hours = typeof supportHours === "string" ? supportHours : supportHours?.[locale] ?? SUPPORT_AUTO_REPLY_HOURS[locale];
  const statusText = conversationStatus === "CLOSED" ? (locale === "ar" ? "تم إغلاق محادثتك مؤقتًا" : "Your conversation is currently closed") : (locale === "ar" ? "سنتابع الطلب أو الاستفسار فورًا" : "We will continue your request as soon as we can");

  if (locale === "ar") {
    return `${customerName ? `مرحبًا ${customerName}، ` : "مرحبًا، "}${statusText}. نرحب بك في دعم نكزورا. نافذة الاستجابة الخاصة بالدعم هي ${hours}. إذا كان هذا طلبًا عاجلًا، أرفق رقم الطلب أو التفاصيل الإضافية وسنساعدك فورًا.`;
  }

  return `${customerName ? `Hi ${customerName}, ` : "Hi, "}${statusText}. Thanks for contacting Nexora support. Our support response window is ${hours}. If this is urgent, include your order number or a few details and we’ll follow up as quickly as possible.`;
}

const relativeTimeFormatter = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/** Short relative timestamp for message/conversation timestamps, e.g. "5m ago". */
export function formatSupportTime(isoDate: string, now: Date = new Date()): string {
  const diffMs = now.getTime() - new Date(isoDate).getTime();
  const diffMin = Math.round(diffMs / 60_000);
  if (diffMin < 1) return "Just now";
  if (diffMin < 60) return relativeTimeFormatter.format(-diffMin, "minute");
  const diffHour = Math.round(diffMin / 60);
  if (diffHour < 24) return relativeTimeFormatter.format(-diffHour, "hour");
  const diffDay = Math.round(diffHour / 24);
  return relativeTimeFormatter.format(-diffDay, "day");
}
