import type { Metadata } from "next";

import { AuthShell } from "@/components/auth/auth-shell";

export const metadata: Metadata = {
  title: "Authentication error",
};

export default function AuthErrorPage() {
  return (
    <AuthShell
      title="Authentication issue"
      description="We could not complete that sign-in request. Please try again."
    >
      <p className="text-sm text-muted-foreground">
        If the problem continues, return to the home page and try signing in again.
      </p>
    </AuthShell>
  );
}
