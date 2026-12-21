import type { Metadata } from "next";

import { requireAdminPage } from "@/lib/admin-guard";
import { NotificationCenter } from "@/components/notifications/notification-center";
import { getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";

export async function generateMetadata(): Promise<Metadata> {
  return { title: getTranslations(await getLocale()).notifAdminCenterTitle };
}

/** The page authorizes itself (the layout renders in parallel); the list API re-checks the database role on every request. */
export default async function AdminNotificationsPage() {
  await requireAdminPage();
  const t = getTranslations(await getLocale());
  return (
    <section className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold">{t.notifAdminCenterTitle}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{t.notifAdminCenterIntro}</p>
      </div>
      <NotificationCenter audience="ADMIN" />
    </section>
  );
}
