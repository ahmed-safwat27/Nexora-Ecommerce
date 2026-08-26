import type { Metadata } from "next";

import AdminSupportList from "@/components/admin/admin-support-list";

export const metadata: Metadata = { title: "Support" };

export default function AdminSupportPage() {
  return (
    <section>
      <h2 className="text-2xl font-bold">Support</h2>
      <p className="mt-1 text-sm text-muted-foreground">Customer conversations, most recently active first.</p>
      <div className="mt-5">
        <AdminSupportList />
      </div>
    </section>
  );
}
