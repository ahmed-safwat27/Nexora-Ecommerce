import { notFound, redirect } from "next/navigation";

import { auth } from "@/auth";
import { AdminNav } from "@/components/admin/admin-nav";
import { isAdminRole } from "@/lib/auth-utils";
import { prisma } from "@/lib/prisma";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await auth();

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
      <aside>
        <h1 className="mb-4 text-2xl font-bold">Administration</h1>
        <AdminNav />
      </aside>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
