import { getTranslations, type Locale } from "@/lib/i18n";

export type EnumGroup =
  | "paymentProvider"
  | "orderStatus"
  | "paymentStatus"
  | "paymentMethod"
  | "shippingMethod"
  | "discountType"
  | "inventoryReason"
  | "entityStatus"
  | "conversationStatus"
  | "supportCategory"
  | "senderRole"
  | "reconciliationStatus"
  | "reconciliationReason";

const pascal = (value: string) =>
  value
    .toLowerCase()
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");

/**
 * Localized label for a database enum value (e.g. order status). The raw value
 * is returned for an unknown value so new enum members never render blank;
 * tests/i18n.test.ts fails if a Prisma enum value lacks a label.
 */
export function enumLabel(locale: Locale, group: EnumGroup, value: string | null | undefined): string {
  if (!value) return "";
  const dictionary = getTranslations(locale) as Record<string, string>;
  return dictionary[`${group}${pascal(value)}`] ?? value;
}
