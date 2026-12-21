import { notFound } from "next/navigation";

import { ChatPanel } from "@/components/intelligence/chat-panel";
import { requireAdminPage } from "@/lib/admin-guard";
import { getIntelligenceConfig } from "@/lib/intelligence/config.server";
import { isSurfaceEnabled } from "@/lib/intelligence/config";
import { CHAT_STRINGS } from "@/lib/intelligence/ui-strings";
import { getLocale } from "@/lib/i18n-server";

/**
 * Track B / AI-1 admin chat surface. Feature-flagged (404 when off, the default). Like every admin page it calls
 * `requireAdminPage()` before doing anything else: the layout's check alone does not stop a page from running.
 */
export default async function AdminAssistantPage() {
  const config = getIntelligenceConfig();
  if (!isSurfaceEnabled(config, "admin")) notFound();

  await requireAdminPage();

  const strings = CHAT_STRINGS[(await getLocale()) === "ar" ? "ar" : "en"];
  return (
    <section>
      <h2 className="mb-6 text-2xl font-bold">{strings.title.admin}</h2>
      <ChatPanel assistant="admin" strings={strings} showFakeProviderNotice={config.provider === "fake"} />
    </section>
  );
}
