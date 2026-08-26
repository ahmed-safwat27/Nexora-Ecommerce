import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { auth } from "@/auth";
import CustomerSupportPanel from "@/components/support/customer-support-panel";
import { SUPPORT_AUTO_REPLY_HOURS } from "@/lib/support";

export const metadata: Metadata = { title: "Support" };

export default async function SupportPage() {
  const session = await auth();

  if (!session?.user) {
    redirect("/auth/signin?callbackUrl=/account/support");
  }

  return (
    <section>
      <div className="mb-6">
        <h2 className="text-2xl font-bold">Support</h2>
        <p className="mt-1 text-sm text-muted-foreground">Message our team about an order or anything else. Support hours: {SUPPORT_AUTO_REPLY_HOURS.en}</p>
      </div>
      <CustomerSupportPanel />
    </section>
  );
}
