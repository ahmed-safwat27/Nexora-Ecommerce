import "server-only";

import { cookies } from "next/headers";
import { getSafeLocale, LOCALE_COOKIE, type Locale } from "@/lib/i18n";

/** Reads the visitor's locale from the locale cookie (server components only). */
export async function getLocale(): Promise<Locale> {
  return getSafeLocale((await cookies()).get(LOCALE_COOKIE)?.value);
}
