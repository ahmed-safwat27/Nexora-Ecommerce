import type { Metadata } from "next";

import { ComingSoonPage } from "@/components/intelligence/coming-soon";
import { requireAdminPage } from "@/lib/admin-guard";
import { getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";
import { isSurfaceEnabled } from "@/lib/intelligence/config";
import { getIntelligenceConfig } from "@/lib/intelligence/config.server";

/**
 * Competition-preview Coming Soon page for administrator-facing Nexora Intelligence features that are not implemented.
 * Like every admin page it calls `requireAdminPage()` first (the layout's check alone does not stop a page from running).
 * It calls no model, no provider and no API.
 */
export async function generateMetadata(): Promise<Metadata> {
  return { title: getTranslations(await getLocale()).aiSoonNav };
}

export default async function AdminIntelligencePage() {
  await requireAdminPage();
  const t = getTranslations(await getLocale());
  const enabled = isSurfaceEnabled(getIntelligenceConfig(), "admin");

  return (
    <ComingSoonPage
      eyebrow={t.aiSoonEyebrow}
      title={t.aiSoonAdminTitle}
      intro={t.aiSoonAdminIntro}
      todayHeading={t.aiSoonTodayHeading}
      available={{
        title: t.aiSoonAdminNowTitle,
        body: t.aiSoonAdminNowBody,
        enabled,
        href: "/admin/assistant",
        labels: { available: t.aiSoonStatusAvailable, notEnabled: t.aiSoonStatusNotEnabled, open: t.aiSoonOpen, disabledNote: t.aiSoonDisabledNote },
      }}
      plannedHeading={t.aiSoonPlannedHeading}
      plannedNote={t.aiSoonPlannedNote}
      comingSoonLabel={t.aiSoonStatusComingSoon}
      planned={[
        { id: "insights", title: t.aiSoonAInsightsTitle, body: t.aiSoonAInsightsBody },
        { id: "inventory", title: t.aiSoonAInventoryTitle, body: t.aiSoonAInventoryBody },
        { id: "automation", title: t.aiSoonAAutomationTitle, body: t.aiSoonAAutomationBody },
        { id: "analytics", title: t.aiSoonAAnalyticsTitle, body: t.aiSoonAAnalyticsBody },
        { id: "billing", title: t.aiSoonABillingTitle, body: t.aiSoonABillingBody },
      ]}
    />
  );
}
