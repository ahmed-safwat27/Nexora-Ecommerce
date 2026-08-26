import type { Metadata } from "next";

import { AuthShell } from "@/components/auth/auth-shell";
import { SignUpForm } from "@/components/auth/sign-up-form";

export const metadata: Metadata = {
  title: "Create account",
};

export default function SignUpPage() {
  return (
    <AuthShell
      title="Create your account"
      description="Join Nexora to save favorites, track orders, and check out faster."
    >
      <SignUpForm />
    </AuthShell>
  );
}
