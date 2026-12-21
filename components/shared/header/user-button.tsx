"use client";

import Link from "next/link";
import { useSession } from "next-auth/react";
import { LayoutDashboardIcon, Loader2Icon, LogOut, UserRound } from "lucide-react";

import { Button, buttonVariants } from "@/components/ui/button";
import { signOutAction } from "@/lib/actions/auth.actions";
import { useT } from "@/components/shared/locale-provider";
import { cn } from "@/lib/utils";

/**
 * `compact` (the header toolbar) hides the account name and the "Register"
 * button below `xl`, the width range where the toolbar shares the row with the
 * hamburger. They remain available in the drawer, which renders the full form.
 */
export default function UserButton({ compact = false }: { compact?: boolean }) {
  const { t } = useT();
  const { data: session, status } = useSession();

  if (status === "loading") {
    return (
      // Fixed-size placeholder so the header does not jump when the session resolves.
      <div role="status" className="grid h-9 w-24 place-items-center rounded-full border border-border bg-background">
        <Loader2Icon aria-hidden="true" className="size-4 animate-spin text-muted-foreground" />
        <span className="sr-only">{t.loading}</span>
      </div>
    );
  }

  if (!session?.user) {
    return (
      <div className="flex items-center gap-1">
        <Link
          href="/auth/signin"
          className={buttonVariants({ variant: "ghost", className: "text-foreground" })}
        >
          <UserRound aria-hidden="true" className="size-4" />
          {t.signIn}
        </Link>
        <Link
          href="/auth/signup"
          className={buttonVariants({ variant: "outline", size: "sm", className: cn(compact && "max-xl:hidden") })}
        >
          {t.register}
        </Link>
      </div>
    );
  }

  const displayName = session.user.name ?? session.user.email ?? t.myAccount;

  return (
    <div className="flex items-center gap-1 rounded-full border border-border bg-background p-1">
      <Link
        href="/account/orders"
        className={buttonVariants({ variant: "ghost", size: "sm", className: "max-w-48" })}
        // Label-in-name: the accessible name contains the visible account name.
        aria-label={`${t.myAccount}: ${displayName}`}
      >
        <UserRound aria-hidden="true" className="size-4" />
        <bdi dir="auto" className={cn("hidden truncate sm:inline", compact && "max-xl:hidden")}>
          {displayName}
        </bdi>
      </Link>
      <form action={signOutAction}>
        <Button type="submit" variant="ghost" size="sm" className="h-8 px-2">
          <LogOut aria-hidden="true" className="size-4" />
          <span className="sr-only">{t.signOut}</span>
        </Button>
      </form>
      {session.user.role === "ADMIN" ? (
        <Link
          href="/admin"
          className={buttonVariants({ variant: "ghost", size: "sm" })}
          aria-label={t.administration}
        >
          <LayoutDashboardIcon aria-hidden="true" />
        </Link>
      ) : null}
    </div>
  );
}
