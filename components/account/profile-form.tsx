"use client";

import { useActionState } from "react";
import { SaveIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  updateProfileAction,
  type ProfileActionState,
} from "@/lib/actions/profile.actions";
import type { ProfileInput } from "@/lib/validators";
import { useT } from "@/components/shared/locale-provider";

const initialState: ProfileActionState = {};

const fields = [
  { name: "name", labelKey: "accountName", autoComplete: "name" },
  { name: "fullName", labelKey: "recipientName", autoComplete: "name" },
  { name: "address", labelKey: "streetAddress", autoComplete: "street-address" },
  { name: "city", labelKey: "cityLabel", autoComplete: "address-level2" },
  { name: "postalCode", labelKey: "postalCode", autoComplete: "postal-code" },
  { name: "country", labelKey: "countryLabel", autoComplete: "country-name" },
  { name: "phone", labelKey: "phoneNumber", autoComplete: "tel" },
] as const;

export function ProfileForm({ profile }: { profile: ProfileInput }) {
  const { t, lm } = useT();
  const [state, formAction, pending] = useActionState(
    updateProfileAction,
    initialState,
  );

  return (
    <form action={formAction} className="rounded-xl border bg-card p-6">
      <div className="grid gap-5 sm:grid-cols-2">
        {fields.map((field) => {
          const error = state.fieldErrors?.[field.name]?.[0];
          const spansBothColumns = field.name === "address";

          return (
            <div key={field.name} className={spansBothColumns ? "sm:col-span-2" : undefined}>
              <label htmlFor={field.name} className="mb-2 block text-sm font-medium">
                {t[field.labelKey]}
              </label>
              <Input
                id={field.name}
                name={field.name}
                autoComplete={field.autoComplete}
                defaultValue={profile[field.name]}
                aria-invalid={Boolean(error)}
                aria-describedby={error ? `${field.name}-error` : undefined}
                required
              />
              {error ? (
                <p id={`${field.name}-error`} className="mt-1 text-sm text-destructive-text">
                  {lm(error)}
                </p>
              ) : null}
            </div>
          );
        })}
      </div>

      {state.message ? (
        <p
          role="status"
          className={`mt-5 rounded-md p-3 text-sm ${
            state.success
              ? "bg-success/10 text-success-text"
              : "bg-destructive/10 text-destructive-text"
          }`}
        >
          {lm(state.message)}
        </p>
      ) : null}

      <Button type="submit" size="lg" className="mt-5" disabled={pending}>
        <SaveIcon />
        {pending ? t.saving : t.saveProfile}
      </Button>
    </form>
  );
}
