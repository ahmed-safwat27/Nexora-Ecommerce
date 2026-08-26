"use client";

import Link from "next/link";
import { useSession } from "next-auth/react";
import { LayoutDashboardIcon, LogOut, UserRound } from "lucide-react";

import { Button, buttonVariants } from "@/components/ui/button";
import { signOutAction } from "@/lib/actions/auth.actions";

export default function UserButton() {
  const { data: session, status } = useSession();

  if (status === "loading") {
    return (
      <Button variant="ghost" className="text-foreground" disabled>
        <UserRound className="size-4" />
        Loading...
      </Button>
    );
  }

  if (!session?.user) {
    return (
      <div className="flex items-center gap-1">
        <Link
          href="/auth/signin"
          className={buttonVariants({ variant: "ghost", className: "text-foreground" })}
        >
          <UserRound className="size-4" />
          Sign in
        </Link>
        <Link
          href="/auth/signup"
          className={buttonVariants({ variant: "outline", size: "sm" })}
        >
          Register
        </Link>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-1 rounded-full border border-border bg-background p-1">
      <Link
        href="/account/orders"
        className={buttonVariants({ variant: "ghost", size: "sm", className: "max-w-48" })}
        aria-label="My account"
      >
        <UserRound className="size-4" />
        <span className="hidden truncate sm:inline">
          {session.user.name ?? session.user.email}
        </span>
        <span className="sr-only sm:hidden">My account</span>
      </Link>
      <form action={signOutAction}>
        <Button type="submit" variant="ghost" size="sm" className="h-8 px-2">
          <LogOut className="size-4" />
          <span className="sr-only">Sign out</span>
        </Button>
      </form>
      {session.user.role === "ADMIN" ? (
        <Link
          href="/admin"
          className={buttonVariants({ variant: "ghost", size: "sm" })}
          aria-label="Administration"
        >
          <LayoutDashboardIcon />
        </Link>
      ) : null}
    </div>
  );
}
