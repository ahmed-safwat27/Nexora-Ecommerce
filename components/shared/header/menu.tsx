"use client";

import Link from "next/link";
import { MenuIcon, SearchIcon, ShoppingBagIcon } from "lucide-react";
import ModeToggle from "./mode-toggle";
import UserButton from "./user-button";
import NotificationBell from "@/components/admin/notification-bell";
import { Button, buttonVariants } from "@/components/ui/button";
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { useAdminNotifications } from "@/lib/hooks/use-admin-notifications";

const links = [{ href: "/", label: "Home" }, { href: "/search", label: "Shop" }, { href: "/categories", label: "Categories" }] as const;

export default function Menu() {
  // Called once here and passed to both bell positions below (desktop and
  // mobile toolbars, CSS-toggled) so there's a single fetch/poll loop
  // instead of one per rendered position.
  const notificationState = useAdminNotifications();

  return (
    <div className="flex items-center justify-end gap-1">
      {/* Desktop navigation - visible on lg screens and above */}
      <nav aria-label="Primary navigation" className="hidden items-center gap-1 xl:flex">
        {links.map((link) => (
          <Link
            key={link.href}
            href={link.href}
            className={buttonVariants({ variant: "ghost", size: "sm" })}
          >
            {link.label}
          </Link>
        ))}
      </nav>

      {/* Desktop utilities - visible on md screens and above */}
      <div className="hidden items-center gap-1 lg:flex">
        <ModeToggle />
        <NotificationBell {...notificationState} />
        <Link
          href="/cart"
          className={buttonVariants({ variant: "ghost", size: "icon" })}
          aria-label="Shopping cart"
        >
          <ShoppingBagIcon className="size-4" />
        </Link>
        <UserButton />
      </div>

      {/* Tablet search - visible on sm to lg screens */}
      <Link
        href="/search"
        className={buttonVariants({ variant: "ghost", size: "icon", className: "lg:hidden" })}
        aria-label="Search catalog"
      >
        <SearchIcon className="size-5" />
      </Link>

      {/* Tablet cart - visible on sm to md screens */}
      <Link
        href="/cart"
        className={buttonVariants({ variant: "ghost", size: "icon", className: "lg:hidden" })}
        aria-label="Shopping cart"
      >
        <ShoppingBagIcon className="size-5" />
      </Link>

      {/* Tablet/mobile notification bell - renders nothing for non-Admins */}
      <div className="lg:hidden">
        <NotificationBell {...notificationState} />
      </div>

      {/* Mobile/tablet menu button - visible below xl screens */}
      <div className="xl:hidden">
        <Sheet>
          <SheetTrigger
            render={
              <Button variant="ghost" size="icon" aria-label="Open navigation menu" />
            }
          >
            <MenuIcon className="size-5" />
          </SheetTrigger>
          <SheetContent className="flex flex-col p-6 pt-16">
            <SheetTitle className="text-2xl font-bold">Explore Nexora</SheetTitle>
            <SheetDescription>
              Navigate the store, account, and appearance settings.
            </SheetDescription>

            {/* Main navigation */}
            <nav aria-label="Mobile navigation" className="mt-6 flex flex-col gap-1">
              {links.map((link) => (
                <SheetClose
                  key={link.href}
                  render={
                    <Link
                      href={link.href}
                      className={buttonVariants({
                        variant: "ghost",
                        size: "lg",
                        className: "w-full justify-start text-base",
                      })}
                    />
                  }
                >
                  {link.label}
                </SheetClose>
              ))}
            </nav>

            {/* Utilities in mobile menu */}
            <div className="mt-auto space-y-4 border-t pt-5">
              <div className="flex items-center justify-between">
                <span className="text-sm text-muted-foreground">Appearance</span>
                <ModeToggle />
              </div>
              <UserButton />
            </div>
          </SheetContent>
        </Sheet>
      </div>
    </div>
  );
}
