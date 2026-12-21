"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { BellIcon, BoxesIcon, CreditCardIcon, LayoutDashboardIcon, LifeBuoyIcon, PackageSearchIcon, ShoppingBagIcon, SparklesIcon, TagsIcon, TicketPercentIcon, UsersIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { buttonVariants } from "@/components/ui/button";
import SupportNavBadge from "@/components/admin/support-nav-badge";
import { useT } from "@/components/shared/locale-provider";
import type { TranslationKey } from "@/lib/i18n";

const links = [
  { href: "/admin", labelKey: "adminNavDashboard", icon: LayoutDashboardIcon, exact: true },
  { href: "/admin/products", labelKey: "adminNavProducts", icon: BoxesIcon, exact: false },
  { href: "/admin/categories", labelKey: "categories", icon: TagsIcon, exact: false },
  { href: "/admin/inventory", labelKey: "adminNavInventory", icon: PackageSearchIcon, exact: false },
  { href: "/admin/orders", labelKey: "footerOrders", icon: ShoppingBagIcon, exact: false },
  { href: "/admin/payments", labelKey: "adminNavPayments", icon: CreditCardIcon, exact: false },
  { href: "/admin/coupons", labelKey: "adminNavCoupons", icon: TicketPercentIcon, exact: false },
  { href: "/admin/customers", labelKey: "adminNavCustomers", icon: UsersIcon, exact: false },
  { href: "/admin/support", labelKey: "support", icon: LifeBuoyIcon, exact: false },
  { href: "/admin/notifications", labelKey: "notifAdminNav", icon: BellIcon, exact: false },
  { href: "/admin/intelligence", labelKey: "aiSoonNav", icon: SparklesIcon, exact: false },
] as const satisfies ReadonlyArray<{ href: string; labelKey: TranslationKey; icon: unknown; exact: boolean }>;

export function AdminNav() {
  const pathname = usePathname();
  const { t } = useT();

  return (
    <nav aria-label={t.administrationNavigation} className="flex gap-2 overflow-x-auto md:flex-col">
      {links.map(({ href, labelKey, icon: Icon, exact }) => {
        const isActive = exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
        return (
          <Link
            key={href}
            href={href}
            aria-current={isActive ? "page" : undefined}
            className={cn(buttonVariants({ variant: isActive ? "secondary" : "ghost", className: "justify-start" }))}
          >
            <Icon /> {t[labelKey]}
            {href === "/admin/support" ? <SupportNavBadge /> : null}
          </Link>
        );
      })}
    </nav>
  );
}
