import "server-only";

import { cache } from "react";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { isAdminRole } from "@/lib/auth-utils";

/**
 * Page-level admin authorization.
 *
 * `app/(root)/admin/layout.tsx` also checks the role, but Next.js renders a page in
 * parallel with its layout, so a layout check alone does not stop the page from
 * running its queries (and streaming their results). Every admin page therefore
 * calls this first, before touching any data. Mirrors the layout's behaviour:
 * signed-out -> sign-in redirect, signed-in non-admin -> 404.
 *
 * Wrapped in `cache()` so repeated calls within one request cost a single lookup.
 */
export const requireAdminPage = cache(async (): Promise<string> => {
  const session = await auth();
  if (!session?.user?.id) {
    redirect("/auth/signin?callbackUrl=/admin");
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { role: true },
  });

  if (!isAdminRole(user?.role)) {
    notFound();
  }

  return session.user.id;
});
