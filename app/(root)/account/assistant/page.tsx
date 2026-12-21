import { notFound, redirect } from "next/navigation";

import { auth } from "@/auth";
import { CustomerAssistant } from "@/components/intelligence/customer-assistant";
import { getIntelligenceConfig } from "@/lib/intelligence/config.server";
import { isSurfaceEnabled } from "@/lib/intelligence/config";
import { resolveUiContext } from "@/lib/intelligence/ui-context";
import { CUSTOMER_STRINGS } from "@/lib/intelligence/ui-strings";
import { getLocale } from "@/lib/i18n-server";

/**
 * Track B Customer AI for SIGNED-IN customers (AI-1 surface, rebuilt in AI-2). Feature-flagged: with NEXORA_AI_ENABLED /
 * NEXORA_AI_CUSTOMER_ENABLED off (the default) this route is a 404 and nothing links to it.
 * Optional `?product=<slug>` / `?category=<slug>` attach the page the customer came from; the server validates and resolves them.
 */
export default async function CustomerAssistantPage({ searchParams }: { searchParams: Promise<{ product?: string | string[]; category?: string | string[] }> }) {
  const config = getIntelligenceConfig();
  if (!isSurfaceEnabled(config, "customer")) notFound();

  const session = await auth();
  if (!session?.user?.id) redirect("/auth/signin?callbackUrl=/account/assistant");

  const locale = (await getLocale()) === "ar" ? "ar" : "en";
  const context = await resolveUiContext(await searchParams);
  const strings = CUSTOMER_STRINGS[locale];
  return (
    <section>
      <h2 className="mb-6 text-2xl font-bold">{strings.title}</h2>
      <CustomerAssistant strings={strings} locale={locale} anonymous={false} context={context} showFakeProviderNotice={config.provider === "fake"} />
    </section>
  );
}
