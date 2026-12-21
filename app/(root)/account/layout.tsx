import Link from "next/link";
import { redirect } from "next/navigation";
import { BellIcon, LifeBuoyIcon, MapPinIcon, PackageIcon, SparklesIcon, UserRoundIcon } from "lucide-react";

import { auth } from "@/auth";
import CustomerSupportBadge from "@/components/support/customer-support-badge";
import { buttonVariants } from "@/components/ui/button";
import { getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";

export default async function AccountLayout({ children }: { children: React.ReactNode }) {
  const session = await auth();
  const t = getTranslations(await getLocale());

  if (!session?.user) {
    redirect("/auth/signin?callbackUrl=/account/orders");
  }

  return (
    <div className="grid gap-8 md:grid-cols-[14rem_1fr]">
      <aside className="min-w-0 rounded-2xl border bg-card p-4 md:self-start">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-primary-text">Nexora</p>
        <h1 className="mb-4 mt-1 text-2xl font-bold">{t.myAccount}</h1>
        <nav aria-label={t.accountNavigation} className="flex gap-2 overflow-x-auto md:flex-col">
          <Link
            href="/account/orders"
            className={buttonVariants({ variant: "ghost", className: "justify-start" })}
          >
            <PackageIcon />
            {t.footerOrders}
          </Link>
          <Link
            href="/account/notifications"
            className={buttonVariants({ variant: "ghost", className: "justify-start" })}
          >
            <BellIcon />
            {t.notifAccountNav}
          </Link>
          <Link
            href="/account/profile"
            className={buttonVariants({ variant: "ghost", className: "justify-start" })}
          >
            <UserRoundIcon />
            {t.footerProfile}
          </Link>
          <Link
            href="/account/addresses"
            className={buttonVariants({ variant: "ghost", className: "justify-start" })}
          >
            <MapPinIcon />
            {t.addressBookNav}
          </Link>
          <Link
            href="/account/support"
            className={buttonVariants({ variant: "ghost", className: "justify-start" })}
          >
            <LifeBuoyIcon />
            {t.support}
            <CustomerSupportBadge />
          </Link>
          <Link
            href="/account/intelligence"
            className={buttonVariants({ variant: "ghost", className: "justify-start" })}
          >
            <SparklesIcon />
            {t.aiSoonNav}
          </Link>
        </nav>
      </aside>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
