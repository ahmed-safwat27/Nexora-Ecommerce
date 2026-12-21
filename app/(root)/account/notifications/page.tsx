import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { auth } from "@/auth";
import { NotificationCenter } from "@/components/notifications/notification-center";
import { NotificationPreferencesForm } from "@/components/notifications/notification-preferences-form";
import { getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";
import { getCustomerRecipientId } from "@/lib/notifications/access";
import { getNotificationPreferences } from "@/lib/notifications/service";
import { prisma } from "@/lib/prisma";

export async function generateMetadata(): Promise<Metadata> {
  return { title: getTranslations(await getLocale()).notifCenterTitle };
}

export default async function CustomerNotificationsPage() {
  const session = await auth();
  const userId = session?.user?.id ? await getCustomerRecipientId() : null;
  if (!userId) redirect("/auth/signin?callbackUrl=/account/notifications");

  const t = getTranslations(await getLocale());
  const preferences = await getNotificationPreferences(prisma, userId);

  return (
    <section className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold">{t.notifCenterTitle}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{t.notifCenterIntro}</p>
      </div>
      <NotificationCenter audience="CUSTOMER" />
      <NotificationPreferencesForm orderUpdates={preferences.orderUpdates} />
    </section>
  );
}
