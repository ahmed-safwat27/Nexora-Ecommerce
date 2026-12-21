import Image from "next/image";
import Link from "next/link";
import Menu from "./menu";
import HeaderSearch from "./header-search";
import { APP_NAME } from "@/lib/constants";
import logo from "@/app/asset/images/logo.png";
import { Container } from "@/components/ui/container";
import { getLocale } from "@/lib/i18n-server";
import { getTranslations } from "@/lib/i18n";

export default async function Header() {
  const locale = await getLocale();
  const t = getTranslations(locale);
  return (
    <header className="sticky top-0 z-40 border-b bg-background/95 backdrop-blur supports-backdrop-filter:bg-background/85">
      {/* Top announcement bar */}
      <div className="border-b bg-foreground px-4 py-1.5 text-center text-xs font-semibold uppercase tracking-[0.16em] text-background">
        {t.everydayObjectsDesignedWithIntent}
      </div>

      {/* Main header with container */}
      <Container className="flex min-h-16 items-center gap-2 sm:gap-3">
        {/* Logo */}
        <Link
          href="/"
          className="min-w-0 shrink rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
        >
          <Image
            src={logo}
            alt={APP_NAME}
            width={171}
            height={28}
            className="h-auto w-34 max-w-full sm:w-[10.6875rem]"
            priority
          />
        </Link>

        {/* Desktop search - hidden on mobile/tablet */}
        <HeaderSearch locale={locale} />

        {/* Navigation menu */}
        <Menu locale={locale} />
      </Container>
    </header>
  );
}
