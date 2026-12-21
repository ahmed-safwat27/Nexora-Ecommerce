import type { Metadata } from "next";

import { AuthShell } from "@/components/auth/auth-shell";
import { SignInForm } from "@/components/auth/sign-in-form";
import { getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";

export async function generateMetadata(): Promise<Metadata> {
  return { title: getTranslations(await getLocale()).signIn };
}

export default async function SignInPage() {
  const t = getTranslations(await getLocale());
  return (
    <AuthShell
      title={t.welcomeBack}
      description={t.signInToContinue}
    >
      <SignInForm />
    </AuthShell>
  );
}
