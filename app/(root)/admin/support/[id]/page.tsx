import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { auth } from "@/auth";
import { Breadcrumbs } from "@/components/shared/breadcrumbs";
import AdminSupportDetail from "@/components/admin/admin-support-detail";
import { isAdminRole } from "@/lib/auth-utils";
import { prisma } from "@/lib/prisma";
import { conversationIdSchema } from "@/lib/validators";

export const metadata: Metadata = { title: "Conversation" };

export default async function AdminSupportConversationPage({ params }: { params: Promise<{ id: string }> }) {
  // Re-checked here (not just relied on from the Admin layout), matching
  // app/(root)/admin/orders/[id]/page.tsx — defense in depth on a page that
  // reads one specific record by ID.
  const session = await auth();
  if (!session?.user) redirect("/auth/signin?callbackUrl=/admin");
  const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { role: true } });
  if (!isAdminRole(user?.role)) notFound();

  const id = conversationIdSchema.safeParse((await params).id);
  if (!id.success) notFound();

  const conversation = await prisma.supportConversation.findUnique({
    where: { id: id.data },
    select: { customer: { select: { name: true, email: true } } },
  });
  if (!conversation) notFound();

  return (
    <div className="space-y-6">
      <Breadcrumbs items={[{ label: "Admin", href: "/admin" }, { label: "Support", href: "/admin/support" }, { label: conversation.customer.name ?? conversation.customer.email }]} />
      <AdminSupportDetail conversationId={id.data} initialCustomer={conversation.customer} />
    </div>
  );
}
