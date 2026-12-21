"use client";

import { useActionState, useState } from "react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useT } from "@/components/shared/locale-provider";
import { signUpAction, type AuthActionState } from "@/lib/actions/auth.actions";

const initialState: AuthActionState = {};

export function SignUpForm() {
  const { t, lm } = useT();
  const [state, formAction, pending] = useActionState(signUpAction, initialState);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  return (
    <form action={formAction} className="space-y-5">
      <div className="space-y-2">
        <label htmlFor="name" className="text-sm font-medium">
          {t.nameLabel}
        </label>
        <Input
          id="name"
          name="name"
          type="text"
          autoComplete="name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={t.yourFullName}
          required
        />
        {state?.fieldErrors?.name ? (
          <p className="text-sm text-destructive-text">{lm(state.fieldErrors.name[0])}</p>
        ) : null}
      </div>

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
          autoComplete="new-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          placeholder={t.createPasswordPlaceholder}
          required
        />
        {state?.fieldErrors?.password ? (
          <p className="text-sm text-destructive-text">{lm(state.fieldErrors.password[0])}</p>
        ) : null}
      </div>

      <div className="space-y-2">
        <label htmlFor="confirmPassword" className="text-sm font-medium">
          {t.confirmPasswordLabel}
        </label>
        <Input
          id="confirmPassword"
          name="confirmPassword"
          type="password"
          autoComplete="new-password"
          value={confirmPassword}
          onChange={(event) => setConfirmPassword(event.target.value)}
          placeholder={t.confirmPasswordPlaceholder}
          required
        />
        {state?.fieldErrors?.confirmPassword ? (
          <p className="text-sm text-destructive-text">{lm(state.fieldErrors.confirmPassword[0])}</p>
        ) : null}
      </div>

      {state?.error ? (
        <div className="rounded-md border border-destructive/20 bg-destructive/10 px-3 py-2 text-sm text-destructive-text">
          {lm(state.error)}
        </div>
      ) : null}

      <Button type="submit" className="w-full" disabled={pending}>
        {pending ? t.creatingAccount : t.createAccount}
      </Button>

      <p className="text-center text-sm text-muted-foreground">
        {t.alreadyHaveAccount} <Link href="/auth/signin" className="font-medium text-primary-text hover:underline">{t.signIn}</Link>
      </p>
    </form>
  );
}
