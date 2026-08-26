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

const initialState: ProfileActionState = {};

const fields = [
  { name: "name", label: "Account name", autoComplete: "name" },
  { name: "fullName", label: "Recipient name", autoComplete: "name" },
  { name: "address", label: "Street address", autoComplete: "street-address" },
  { name: "city", label: "City", autoComplete: "address-level2" },
  { name: "postalCode", label: "Postal code", autoComplete: "postal-code" },
  { name: "country", label: "Country", autoComplete: "country-name" },
  { name: "phone", label: "Phone number", autoComplete: "tel" },
] as const;

export function ProfileForm({ profile }: { profile: ProfileInput }) {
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
                {field.label}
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
                <p id={`${field.name}-error`} className="mt-1 text-sm text-destructive">
                  {error}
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
              ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
              : "bg-destructive/10 text-destructive"
          }`}
        >
          {state.message}
        </p>
      ) : null}

      <Button type="submit" size="lg" className="mt-5" disabled={pending}>
        <SaveIcon />
        {pending ? "Saving..." : "Save profile"}
      </Button>
    </form>
  );
}
