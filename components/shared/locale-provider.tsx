"use client";

import { createContext, useContext, useMemo, type ReactNode } from "react";
import { getTranslations, localizeMessage, type Locale } from "@/lib/i18n";

const LocaleContext = createContext<Locale>("en");

/** Mounted once in the root layout; the locale comes from the server cookie. */
export function LocaleProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
  return <LocaleContext.Provider value={locale}>{children}</LocaleContext.Provider>;
}

export function useLocale(): Locale {
  return useContext(LocaleContext);
}

/** Translations + server-message localizer for client components. */
export function useT() {
  const locale = useLocale();
  return useMemo(
    () => ({
      locale,
      t: getTranslations(locale),
      /** Localizes a message returned by a Server Action or Zod schema. */
      lm: (message: string | null | undefined) => localizeMessage(locale, message),
    }),
    [locale],
  );
}
