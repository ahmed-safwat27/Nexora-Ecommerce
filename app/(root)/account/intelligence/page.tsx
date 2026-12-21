import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { auth } from "@/auth";
import { ComingSoonPage } from "@/components/intelligence/coming-soon";
import { getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";
import { isSurfaceEnabled } from "@/lib/intelligence/config";
import { getIntelligenceConfig } from "@/lib/intelligence/config.server";

/**
 * Competition-preview Coming Soon page for customer-facing Nexora Intelligence features that are not implemented.
 * Signed-in only (the account layout and the proxy both require a session). It reads the feature flag only to show
 * whether the implemented assistant is enabled; it calls no model, no provider and no API.
 */
export async function generateMetadata(): Promise<Metadata> {
  return { title: getTranslations(await getLocale()).aiSoonNav };
}

export default async function AccountIntelligencePage() {
  const session = await auth();
  if (!session?.user?.id) redirect("/auth/signin?callbackUrl=/account/intelligence");
  const t = getTranslations(await getLocale());
  const enabled = isSurfaceEnabled(getIntelligenceConfig(), "customer");

  return (
    <ComingSoonPage
      eyebrow={t.aiSoonEyebrow}
      title={t.aiSoonCustomerTitle}
      intro={t.aiSoonCustomerIntro}
      todayHeading={t.aiSoonTodayHeading}
      available={{
        title: t.aiSoonCustomerNowTitle,
        body: t.aiSoonCustomerNowBody,
        enabled,
        href: "/account/assistant",
        labels: { available: t.aiSoonStatusAvailable, notEnabled: t.aiSoonStatusNotEnabled, open: t.aiSoonOpen, disabledNote: t.aiSoonDisabledNote },
      }}
      plannedHeading={t.aiSoonPlannedHeading}
      plannedNote={t.aiSoonPlannedNote}
      comingSoonLabel={t.aiSoonStatusComingSoon}
      planned={[
        { id: "cards", title: t.aiSoonCCardsTitle, body: t.aiSoonCCardsBody },
        { id: "personal", title: t.aiSoonCPersonalTitle, body: t.aiSoonCPersonalBody },
        { id: "model", title: t.aiSoonCModelTitle, body: t.aiSoonCModelBody },
        { id: "handoff", title: t.aiSoonCHandoffTitle, body: t.aiSoonCHandoffBody },
      ]}
    />
  );
}
