import type { Metadata } from "next";
import { cookies } from "next/headers";
import "./asset/styles/globals.css";
import { APP_NAME, APP_DESCRIPTION, SERVER_URL } from "@/lib/constants";
import { ThemeProvider } from "next-themes";
import { SessionProvider } from "next-auth/react";
import { Toaster } from "@/components/ui/toast";
import { connection } from "next/server";
import { getSafeLocale, isRtl, LOCALE_COOKIE } from "@/lib/i18n";

export const metadata: Metadata = {
  title: {
    template: `%s | Nexora`,
    default: APP_NAME,
  },
  description: APP_DESCRIPTION,
  metadataBase: new URL(SERVER_URL),
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Request-scoped rendering lets Next.js attach proxy.ts's CSP nonce to
  // framework and application scripts.
  await connection();
  const locale = getSafeLocale((await cookies()).get(LOCALE_COOKIE)?.value);
  const dir = isRtl(locale) ? "rtl" : "ltr";

  return (
    <html lang={locale} dir={dir} suppressHydrationWarning className="font-sans">
      <body className="flex min-h-full flex-col">
        <a href="#main-content" className="sr-only z-[100] rounded-md bg-background p-3 text-foreground focus:not-sr-only focus:fixed focus:left-3 focus:top-3">Skip to main content</a>
        <SessionProvider>
          <ThemeProvider
            attribute="class"
            defaultTheme="dark"
            enableSystem
            disableTransitionOnChange
          >
            <Toaster>
              {children}
            </Toaster>
          </ThemeProvider>
        </SessionProvider>
      </body>
    </html>
  );
}
