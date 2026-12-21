"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { MenuIcon, SearchIcon } from "lucide-react";
import ModeToggle from "./mode-toggle";
import UserButton from "./user-button";
import CartLink from "./cart-link";
import { useSession } from "next-auth/react";
import NotificationBell from "@/components/notifications/notification-bell";
import { Button, buttonVariants } from "@/components/ui/button";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { useNotificationFeed } from "@/lib/hooks/use-notification-feed";
import LanguageSwitcher from "./language-switcher";
import { getTranslations, type Locale } from "@/lib/i18n";
import { cn } from "@/lib/utils";

const links = [{ href: "/", key: "home" }, { href: "/search", key: "shop" }, { href: "/categories", key: "categories" }] as const;

/** Home matches only itself; other destinations also match their sub-routes. */
function isActive(pathname: string, href: string): boolean {
  return href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`);
}

export default function Menu({ locale }: { locale: Locale }) {
  const t = getTranslations(locale);
  const pathname = usePathname();
  // The session only decides which bells to SHOW. Every notification endpoint and action re-checks the owner (and, for the
  // admin inbox, the database role) on the server, so a stale or forged client-side role can't read anything.
  const { data: session } = useSession();
  const isSignedIn = Boolean(session?.user?.id);
  const isAdmin = session?.user?.role === "ADMIN";
  // Each feed is created once here and passed to both bell positions below (desktop and mobile toolbars, CSS-toggled), so
  // there is a single poll loop per audience instead of one per rendered position.
  const customerFeed = useNotificationFeed("CUSTOMER", isSignedIn);
  const adminFeed = useNotificationFeed("ADMIN", isAdmin);

  return (
    <div className="ms-auto flex shrink-0 items-center justify-end gap-1">
      {/* Primary navigation: shown from xl up; below xl the same links live in the drawer. */}
      <nav aria-label={t.primaryNavigation} className="hidden items-center gap-1 xl:flex">
        {links.map((link) => {
          const active = isActive(pathname, link.href);
          return (
            <Link
              key={link.href}
              href={link.href}
              aria-current={active ? "page" : undefined}
              className={buttonVariants({ variant: "ghost", size: "sm", className: cn(active && "bg-muted text-foreground") })}
            >
              {t[link.key]}
            </Link>
          );
        })}
      </nav>

      {/* Utilities: theme, notifications (signed-in users; admins also get the admin inbox), language, cart, account. Shown from lg up. */}
      <div className="hidden items-center gap-1 lg:flex">
        <ModeToggle />
        {isSignedIn ? <NotificationBell feed={customerFeed} /> : null}
        {isAdmin ? <NotificationBell feed={adminFeed} /> : null}
        <LanguageSwitcher locale={locale} />
        <CartLink locale={locale} />
        {/* Compact between lg and xl, where the hamburger shares the row; the drawer shows the full version. */}
        <UserButton compact />
      </div>

      {/* Below lg: search and cart stay one tap away (search opens the catalog search page). */}
      <Link
        href="/search"
        className={buttonVariants({ variant: "ghost", size: "icon", className: "pointer-coarse:size-11 lg:hidden" })}
        aria-label={t.searchCatalog}
      >
        <SearchIcon className="size-5" aria-hidden="true" />
      </Link>
      <CartLink locale={locale} className="lg:hidden" />

      {/* Signed-in customers get the account bell; administrators additionally get the admin bell. */}
      <div className="flex items-center gap-1 lg:hidden">
        {isSignedIn ? <NotificationBell feed={customerFeed} /> : null}
        {isAdmin ? <NotificationBell feed={adminFeed} /> : null}
      </div>

      {/* Drawer: shown below xl, where the inline navigation is hidden. */}
      <div className="xl:hidden">
        <Sheet>
          <SheetTrigger
            render={
              <Button variant="ghost" size="icon" className="pointer-coarse:size-11" aria-label={t.openNavigationMenu} />
            }
          >
            <MenuIcon className="size-5" aria-hidden="true" />
          </SheetTrigger>
          {/* "end" follows the reading direction: right in LTR, left in RTL (where the menu button sits). */}
          <SheetContent side="end" className="flex flex-col p-6 pt-16">
            <SheetTitle className="text-2xl font-bold">{t.explore}</SheetTitle>
            <SheetDescription>
              {t.navigateStoreDescription}
            </SheetDescription>

            {/* Main navigation */}
            <nav aria-label={t.mobileNavigation} className="mt-6 flex flex-col gap-1">
              {links.map((link) => {
                const active = isActive(pathname, link.href);
                return (
                  <SheetClose
                    key={link.href}
                    render={
                      <Link
                        href={link.href}
                        aria-current={active ? "page" : undefined}
                        className={buttonVariants({
                          variant: "ghost",
                          size: "lg",
                          className: cn("w-full justify-start text-base", active && "bg-muted text-foreground"),
                        })}
                      />
                    }
                  >
                    {t[link.key]}
                  </SheetClose>
                );
              })}
            </nav>

            {/* Utilities in mobile menu */}
            <div className="mt-auto space-y-4 border-t pt-5">
              <div className="flex items-center justify-between">
                <span className="text-sm text-muted-foreground">{t.appearance}</span>
                <ModeToggle />
              </div>
              <UserButton />
              <div className="flex justify-center pt-2">
                <LanguageSwitcher locale={locale} />
              </div>
            </div>
          </SheetContent>
        </Sheet>
      </div>
    </div>
  );
}
