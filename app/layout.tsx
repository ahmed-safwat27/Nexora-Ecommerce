import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import "./asset/styles/globals.css";
import { APP_NAME, SERVER_URL } from "@/lib/constants";
import { ThemeProvider } from "next-themes";
import { SessionProvider } from "next-auth/react";
import { Toaster } from "@/components/ui/toast";
import { connection } from "next/server";
import { LocaleProvider } from "@/components/shared/locale-provider";
import { getSafeLocale, getTranslations, isRtl, LOCALE_COOKIE } from "@/lib/i18n";
import localFont from "next/font/local";

// Arabic font - self-hosted (SIL OFL 1.1, see app/fonts) so builds need no network access.
const notoSansArabic = localFont({
  src: "./fonts/NotoSansArabic-arabic-variable.woff2",
  weight: "100 900",
  variable: "--font-noto-arabic",
  display: "swap",
});

// Locale-aware root metadata. An explicit NEXT_PUBLIC_APP_DESCRIPTION chosen by the
// deployer always wins; only the built-in default description is localized.
export async function generateMetadata(): Promise<Metadata> {
  const locale = getSafeLocale((await cookies()).get(LOCALE_COOKIE)?.value);
  return {
    title: {
      template: `%s | Nexora`,
      default: APP_NAME,
    },
    description: process.env.NEXT_PUBLIC_APP_DESCRIPTION || getTranslations(locale).siteDescription,
    metadataBase: new URL(SERVER_URL),
    openGraph: { locale: locale === "ar" ? "ar_EG" : "en_US" },
  };
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Request-scoped rendering lets Next.js attach proxy.ts's CSP nonce to
  // framework and application scripts.
  await connection();
  // next-themes injects an inline init <script> and (for `disableTransitionOnChange`) a runtime <style>; both are
  // blocked by the nonce-based CSP unless they carry the per-request nonce that proxy.ts generated.
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  const locale = getSafeLocale((await cookies()).get(LOCALE_COOKIE)?.value);
  const dir = isRtl(locale) ? "rtl" : "ltr";
  const t = getTranslations(locale);

  return (
    <html lang={locale} dir={dir} suppressHydrationWarning className={`${notoSansArabic.variable} font-sans`}>
      <body className="flex min-h-full flex-col">
        <a href="#main-content" className="sr-only z-[100] rounded-md bg-background p-3 text-foreground focus:not-sr-only focus:fixed focus:start-3 focus:top-3">{t.skipToMainContent}</a>
        <LocaleProvider locale={locale}>
        <SessionProvider>
          <ThemeProvider
            attribute="class"
            defaultTheme="dark"
            enableSystem
            disableTransitionOnChange
            nonce={nonce}
          >
            <Toaster>
              {children}
            </Toaster>
          </ThemeProvider>
        </SessionProvider>
        </LocaleProvider>
      </body>
    </html>
  );
}
