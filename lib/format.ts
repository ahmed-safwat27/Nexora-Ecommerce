import { getIntlLocale, type Locale } from "@/lib/i18n";

type DateInput = Date | string | number | null | undefined;

function toDate(value: DateInput): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

// Presentation only: stored values and time zones are never altered.
export function formatDate(locale: Locale, value: DateInput, options: Intl.DateTimeFormatOptions = { dateStyle: "medium" }): string {
  const date = toDate(value);
  return date ? new Intl.DateTimeFormat(getIntlLocale(locale), options).format(date) : "";
}

export function formatDateTime(locale: Locale, value: DateInput): string {
  return formatDate(locale, value, { dateStyle: "medium", timeStyle: "short" });
}

export function formatNumber(locale: Locale, value: number | string | null | undefined, options?: Intl.NumberFormatOptions): string {
  const n = Number(value);
  return new Intl.NumberFormat(getIntlLocale(locale), options).format(Number.isFinite(n) ? n : 0);
}

export function formatMoney(locale: Locale, value: number | string | null | undefined, currency = "EGP"): string {
  return formatNumber(locale, value, { style: "currency", currency });
}

/**
 * Isolates content that must always read left-to-right (SKUs, emails, URLs,
 * order numbers) when it is interpolated into a *string* that may render in an
 * RTL paragraph. Without it, a value like "ABC-123" can display as "123-ABC"
 * inside Arabic text. In JSX prefer `<bdi dir="ltr">`; this is for message
 * templates such as `formatMessage(t.signedInAs, { email: isolateLtr(email) })`.
 */
export function isolateLtr(value: string): string {
  return `\u2066${value}\u2069`;
}
