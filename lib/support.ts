/**
 * Support helpers shared by the UI (pure, client-safe).
 *
 * The Phase 8 support system lives in lib/support/** (model, state machine, validation, domain service, queries). This file
 * keeps the small helpers that existed before it (preview, relative time, the published support hours) and re-exports the
 * paging and polling constants so there is a single definition of each (lib/support/model.ts).
 */

import { getIntlLocale, getTranslations, type Locale } from "@/lib/i18n";
import { SUPPORT_THREAD_POLL_INTERVAL_MS } from "./support/model";

export {
  SUPPORT_CONVERSATION_PAGE_SIZE, SUPPORT_MESSAGE_PAGE_SIZE, SUPPORT_BADGE_POLL_INTERVAL_MS,
} from "./support/model";

/** Polling interval while a conversation is open. Was 5 s before Phase 8; 15 s is enough for a human conversation. Visible tab only. */
export const SUPPORT_POLL_INTERVAL_MS = SUPPORT_THREAD_POLL_INTERVAL_MS;

/**
 * The support hours the owner published. This is the ONLY source: the support page, the new-request form and the conversation
 * page all display it from here (never a copy). It states when the team works; it is not a response-time promise, and nothing
 * in Phase 8 computes "inside/outside hours" from it (the text names a time zone abbreviation, not a calendar).
 */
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

/**
 * @deprecated RETIRED in Phase 8 and no longer called anywhere. The baseline used it to insert a fake "reply" into the
 * conversation under an administrator's name; Phase 8 forbids fake human replies, so no code path stores or sends this text.
 * Kept only because the pure function still has its original unit test; do not use it for new work.
 */
export function buildAutoReplyMessage({
  customerName,
  conversationStatus,
  supportHours,
  locale = "en",
}: {
  customerName: string;
  conversationStatus?: "OPEN" | "CLOSED" | "WAITING_FOR_CUSTOMER" | "RESOLVED";
  supportHours?: string | Record<"en" | "ar", string>;
  locale?: "en" | "ar";
}): string {
  const hours = typeof supportHours === "string" ? supportHours : supportHours?.[locale] ?? SUPPORT_AUTO_REPLY_HOURS[locale];
  const statusText = conversationStatus === "CLOSED" ? (locale === "ar" ? "تم إغلاق محادثتك مؤقتًا" : "Your conversation is currently closed") : (locale === "ar" ? "سنتابع الطلب أو الاستفسار فورًا" : "We will continue your request as soon as we can");

  if (locale === "ar") {
    return `${customerName ? `مرحبًا ${customerName}، ` : "مرحبًا، "}${statusText}. نرحب بك في دعم Nexora. نافذة الاستجابة الخاصة بالدعم هي ${hours}. إذا كان هذا طلبًا عاجلًا، أرفق رقم الطلب أو التفاصيل الإضافية وسنساعدك فورًا.`;
  }

  return `${customerName ? `Hi ${customerName}, ` : "Hi, "}${statusText}. Thanks for contacting Nexora support. Our support response window is ${hours}. If this is urgent, include your order number or a few details and we’ll follow up as quickly as possible.`;
}


/** Short relative timestamp for message/conversation timestamps, e.g. "5m ago". */
export function formatSupportTime(isoDate: string, now: Date = new Date(), locale: Locale = "en"): string {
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
