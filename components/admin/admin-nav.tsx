"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { BoxesIcon, CreditCardIcon, LayoutDashboardIcon, LifeBuoyIcon, PackageSearchIcon, ShoppingBagIcon, TagsIcon, TicketPercentIcon, UsersIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { buttonVariants } from "@/components/ui/button";
import SupportNavBadge from "@/components/admin/support-nav-badge";

const links = [
  { href: "/admin", label: "Dashboard", icon: LayoutDashboardIcon, exact: true },
  { href: "/admin/products", label: "Products", icon: BoxesIcon, exact: false },
  { href: "/admin/categories", label: "Categories", icon: TagsIcon, exact: false },
  { href: "/admin/inventory", label: "Inventory", icon: PackageSearchIcon, exact: false },
  { href: "/admin/orders", label: "Orders", icon: ShoppingBagIcon, exact: false },
  { href: "/admin/payments", label: "Payments", icon: CreditCardIcon, exact: false },
  { href: "/admin/coupons", label: "Coupons", icon: TicketPercentIcon, exact: false },
  { href: "/admin/customers", label: "Customers", icon: UsersIcon, exact: false },
  { href: "/admin/support", label: "Support", icon: LifeBuoyIcon, exact: false },
] as const;

export function AdminNav() {
  const pathname = usePathname();

  return (
    <nav aria-label="Administration navigation" className="flex gap-2 overflow-x-auto md:flex-col">
      {links.map(({ href, label, icon: Icon, exact }) => {
        const isActive = exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
        return (
          <Link
            key={href}
            href={href}
            aria-current={isActive ? "page" : undefined}
            className={cn(buttonVariants({ variant: isActive ? "secondary" : "ghost", className: "justify-start" }))}
          >
            <Icon /> {label}
            {href === "/admin/support" ? <SupportNavBadge /> : null}
          </Link>
        );
      })}
    </nav>
  );
}
