import { notFound, redirect } from "next/navigation";

import { auth } from "@/auth";
import { CustomerAssistant } from "@/components/intelligence/customer-assistant";
import { getIntelligenceConfig } from "@/lib/intelligence/config.server";
import { isAnonymousEnabled } from "@/lib/intelligence/config";
import { resolveUiContext } from "@/lib/intelligence/ui-context";
import { CUSTOMER_STRINGS } from "@/lib/intelligence/ui-strings";
import { getLocale } from "@/lib/i18n-server";

/**
 * Track B / AI-2 anonymous Customer AI entry. 404 unless the master flag, the customer surface AND NEXORA_AI_ANONYMOUS_ENABLED are on
 * (all off by default), and nothing links here. A signed-in visitor is sent to their own, isolated account assistant; anonymous and
 * signed-in histories are never mixed. Public tools only: order questions need an account.
 *
 * NOTE (Track A dependency AI2-T1): `proxy.ts` redirects signed-out requests to /auth/signin unless the path is on `isPublicStorefrontPath`, and
 * `/assistant` is not yet on it, so signed-out visitors do not reach this page until the integration phase admits it.
 */
export default async function AnonymousAssistantPage({ searchParams }: { searchParams: Promise<{ product?: string | string[]; category?: string | string[] }> }) {
  const config = getIntelligenceConfig();
  if (!isAnonymousEnabled(config)) notFound();

  const session = await auth();
  const query = await searchParams;
  if (session?.user?.id) {
    const first = (v?: string | string[]) => (Array.isArray(v) ? v[0] : v);
    const carry = first(query.product) ? `?product=${encodeURIComponent(first(query.product)!)}` : first(query.category) ? `?category=${encodeURIComponent(first(query.category)!)}` : "";
    redirect(`/account/assistant${carry}`);
  }

  const locale = (await getLocale()) === "ar" ? "ar" : "en";
  const context = await resolveUiContext(query);
  const strings = CUSTOMER_STRINGS[locale];
  return (
    <section className="mx-auto max-w-3xl px-4 py-8">
      <h1 className="mb-6 text-2xl font-bold">{strings.title}</h1>
      <CustomerAssistant strings={strings} locale={locale} anonymous context={context} showFakeProviderNotice={config.provider === "fake"} />
    </section>
  );
}
