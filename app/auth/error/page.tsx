import type { Metadata } from "next";

import { AuthShell } from "@/components/auth/auth-shell";
import { getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";

export async function generateMetadata(): Promise<Metadata> {
  return { title: getTranslations(await getLocale()).authErrorTitle };
}

export default async function AuthErrorPage() {
  const t = getTranslations(await getLocale());
  return (
    <AuthShell
      title={t.authIssue}
      description={t.authIssueDescription}
    >
      <p className="text-sm text-muted-foreground">
        {t.authIssueHint}
      </p>
    </AuthShell>
  );
}
