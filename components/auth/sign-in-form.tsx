"use client";

import { useActionState, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useT } from "@/components/shared/locale-provider";
import { signInAction, type AuthActionState } from "@/lib/actions/auth.actions";
import { getSafeCallbackUrl } from "@/lib/auth-utils";

const initialState: AuthActionState = {};

export function SignInForm() {
  const { t, lm } = useT();
  const searchParams = useSearchParams();
  const [state, formAction, pending] = useActionState(signInAction, initialState);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  const callbackUrl = useMemo(() => {
    const raw = searchParams.get("callbackUrl");
    return getSafeCallbackUrl(raw);
  }, [searchParams]);

  return (
    <form action={formAction} className="space-y-5">
      <input type="hidden" name="callbackUrl" value={callbackUrl} />
      <div className="space-y-2">
        <label htmlFor="email" className="text-sm font-medium">
          {t.emailLabel}
        </label>
        <Input
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="name@example.com"
          required
        />
        {state?.fieldErrors?.email ? (
          <p className="text-sm text-destructive-text">{lm(state.fieldErrors.email[0])}</p>
        ) : null}
      </div>

      <div className="space-y-2">
        <label htmlFor="password" className="text-sm font-medium">
          {t.passwordLabel}
        </label>
        <Input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          placeholder={t.enterPasswordPlaceholder}
          required
        />
        {state?.fieldErrors?.password ? (
          <p className="text-sm text-destructive-text">{lm(state.fieldErrors.password[0])}</p>
        ) : null}
      </div>

      {state?.error ? (
        <div className="rounded-md border border-destructive/20 bg-destructive/10 px-3 py-2 text-sm text-destructive-text">
          {lm(state.error)}
        </div>
      ) : null}

      <Button type="submit" className="w-full" disabled={pending}>
        {pending ? t.signingIn : t.signIn}
      </Button>

      <p className="text-center text-sm text-muted-foreground">
        {t.needAccount} <Link href="/auth/signup" className="font-medium text-primary-text hover:underline">{t.createOne}</Link>
      </p>
    </form>
  );
}
