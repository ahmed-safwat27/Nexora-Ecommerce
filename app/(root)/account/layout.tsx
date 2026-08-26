import Link from "next/link";
import { redirect } from "next/navigation";
import { LifeBuoyIcon, PackageIcon, UserRoundIcon } from "lucide-react";

import { auth } from "@/auth";
import { buttonVariants } from "@/components/ui/button";

export default async function AccountLayout({ children }: { children: React.ReactNode }) {
  const session = await auth();

  if (!session?.user) {
    redirect("/auth/signin?callbackUrl=/account/orders");
  }

  return (
    <div className="grid gap-8 md:grid-cols-[14rem_1fr]">
      <aside className="rounded-2xl border bg-card p-4 md:self-start">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-primary">Nexora</p>
        <h1 className="mb-4 mt-1 text-2xl font-bold">My account</h1>
        <nav aria-label="Account navigation" className="flex gap-2 overflow-x-auto md:flex-col">
          <Link
            href="/account/orders"
            className={buttonVariants({ variant: "ghost", className: "justify-start" })}
          >
            <PackageIcon />
            Orders
          </Link>
          <Link
            href="/account/profile"
            className={buttonVariants({ variant: "ghost", className: "justify-start" })}
          >
            <UserRoundIcon />
            Profile
          </Link>
          <Link
            href="/account/support"
            className={buttonVariants({ variant: "ghost", className: "justify-start" })}
          >
            <LifeBuoyIcon />
            Support
          </Link>
        </nav>
      </aside>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
