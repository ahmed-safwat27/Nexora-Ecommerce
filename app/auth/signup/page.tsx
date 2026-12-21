import type { Metadata } from "next";

import { AuthShell } from "@/components/auth/auth-shell";
import { SignUpForm } from "@/components/auth/sign-up-form";
import { getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";

export async function generateMetadata(): Promise<Metadata> {
  return { title: getTranslations(await getLocale()).createAccount };
}

export default async function SignUpPage() {
  const t = getTranslations(await getLocale());
  return (
    <AuthShell
      title={t.createYourAccount}
      description={t.joinNexora}
    >
      <SignUpForm />
    </AuthShell>
  );
}
