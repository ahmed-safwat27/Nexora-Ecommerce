import { notFound, redirect } from "next/navigation";

import { auth } from "@/auth";
import { AdminNav } from "@/components/admin/admin-nav";
import { isAdminRole } from "@/lib/auth-utils";
import { prisma } from "@/lib/prisma";
import { getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await auth();
  const t = getTranslations(await getLocale());

  if (!session?.user) {
    redirect("/auth/signin?callbackUrl=/admin");
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { role: true },
  });

  if (!isAdminRole(user?.role)) {
    notFound();
  }

  return (
    <div className="grid gap-8 md:grid-cols-[14rem_1fr]">
      <aside className="min-w-0">
        <h1 className="mb-4 text-2xl font-bold">{t.administration}</h1>
        <AdminNav />
      </aside>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
