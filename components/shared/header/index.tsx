import Image from "next/image";
import Link from "next/link";
import Menu from "./menu";
import HeaderSearch from "./header-search";
import { APP_NAME } from "@/lib/constants";
import logo from "@/app/asset/images/logo.png";
import { Container } from "@/components/ui/container";

export default function Header() {
  return (
    <header className="sticky top-0 z-40 border-b bg-background/95 backdrop-blur supports-backdrop-filter:bg-background/85">
      {/* Top announcement bar */}
      <div className="border-b bg-foreground px-4 py-1.5 text-center text-[11px] font-semibold uppercase tracking-[0.16em] text-background">
        Everyday objects. Designed with intent.
      </div>

      {/* Main header with container */}
      <Container className="flex min-h-16 items-center gap-3">
        {/* Logo */}
        <Link
          href="/"
          className="shrink-0 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
        >
          <Image
            src={logo}
            alt={APP_NAME}
            width={122}
            height={40}
            priority
          />
        </Link>

        {/* Desktop search - hidden on mobile/tablet */}
        <HeaderSearch />

        {/* Navigation menu */}
        <Menu />
      </Container>
    </header>
  );
}
