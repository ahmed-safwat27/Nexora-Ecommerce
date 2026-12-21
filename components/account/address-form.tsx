"use client";

import { startTransition, useActionState, useEffect, useReducer, useRef, useState, type FormEvent } from "react";
import { SaveIcon } from "lucide-react";

import { LocationPicker } from "@/components/checkout/location-picker";
import { useT } from "@/components/shared/locale-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  createAddressAction,
  updateAddressAction,
  type AddressActionState,
} from "@/lib/actions/address.actions";
import {
  addressFormReducer,
  firstInvalidAddressField,
  initialAddressFormValues,
  type AddressFormField,
} from "@/lib/addresses/form-state";
import type { AddressView } from "@/lib/addresses/mapping";
import { isFieldErrorVisible, recordFieldEdit, type FieldEdits } from "@/lib/checkout/form-state";

const initialState: AddressActionState = {};

const FIELDS = [
  { name: "fullName", labelKey: "recipientName", autoComplete: "name", required: true },
  { name: "address", labelKey: "streetAddress", autoComplete: "street-address", required: true },
  { name: "city", labelKey: "cityLabel", autoComplete: "address-level2", required: true },
  { name: "postalCode", labelKey: "postalCode", autoComplete: "postal-code", required: true },
  { name: "country", labelKey: "countryLabel", autoComplete: "country-name", required: true },
  { name: "phone", labelKey: "addressPhoneOptional", autoComplete: "tel", required: false },
] as const;

type AddressFormProps = {
  /** The address being edited; omit to add a new one. */
  address?: AddressView;
  /** The customer has no saved address yet, so this one becomes the default automatically. */
  isFirst: boolean;
  /** Pre-fills the recipient for a brand-new address. */
  defaultFullName?: string;
  onDone: (message: string) => void;
  onCancel: () => void;
};

/**
 * Add / edit one address. Like the checkout form, every value lives in one reducer and the submit is
 * taken over (preventDefault + startTransition) so React never auto-resets the form after a failed
 * save; the typed values, the selected map pin and the default checkbox all survive an error.
 *
 * The map picker is the same single implementation used by checkout. Its hidden inputs are submitted
 * with the form; it withholds a pin that no longer matches the street/city, and the server applies
 * the preserve-or-invalidate rules (lib/addresses/location.ts) on top.
 */
export function AddressForm({ address, isFirst, defaultFullName, onDone, onCancel }: AddressFormProps) {
  const { t, lm } = useT();
  const [state, formAction, pending] = useActionState(address ? updateAddressAction : createAddressAction, initialState);
  const [values, dispatch] = useReducer(addressFormReducer, null, () => initialAddressFormValues(address, { fullName: defaultFullName }));
  const [makeDefault, setMakeDefault] = useState(false);
  const [edits, setEdits] = useState<FieldEdits | undefined>(undefined);
  const formRef = useRef<HTMLFormElement>(null);
  const submittingRef = useRef(false);

  function editField(field: AddressFormField, value: string) {
    dispatch({ type: "edit", field, value });
    setEdits((current) => recordFieldEdit(current, state, field));
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || submittingRef.current) return;
    submittingRef.current = true;
    const data = new FormData(event.currentTarget);
    startTransition(() => formAction(data));
  }

  useEffect(() => {
    if (!pending) submittingRef.current = false;
  }, [pending]);

  // Move focus to the first field the server rejected, once per result.
  useEffect(() => {
    const first = firstInvalidAddressField(state.fieldErrors);
    if (!first) return;
    const element = formRef.current?.elements.namedItem(first);
    if (element instanceof HTMLElement) element.focus();
  }, [state]);

  // Hand control back to the list once the server confirms the save.
  useEffect(() => {
    if (state.success) onDone(state.message ?? "");
  }, [state, onDone]);

  const presets = [t.addressLabelHome, t.addressLabelWork, t.addressLabelOther];
  const labelError = isFieldErrorVisible(edits, state, "label") ? state.fieldErrors?.label?.[0] : undefined;

  return (
    <form
      ref={formRef}
      action={formAction}
      onSubmit={handleSubmit}
      aria-labelledby="address-form-title"
      className="rounded-xl border bg-card p-6"
    >
      {address ? <input type="hidden" name="addressId" value={address.id} /> : null}
      <h3 id="address-form-title" className="mb-5 text-lg font-semibold">
        {address ? t.addressFormEditTitle : t.addressFormAddTitle}
      </h3>

      <div className="grid gap-5 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label htmlFor="label" className="mb-2 block text-sm font-medium">{t.addressLabelField}</label>
          <Input
            id="label"
            name="label"
            value={values.label}
            onChange={(event) => editField("label", event.target.value)}
            aria-invalid={Boolean(labelError)}
            aria-describedby={labelError ? "label-error label-hint" : "label-hint"}
          />
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span id="label-hint" className="text-xs text-muted-foreground">{t.addressLabelHint}</span>
            {presets.map((preset) => (
              <Button key={preset} type="button" variant="outline" size="sm" onClick={() => editField("label", preset)}>
                {preset}
              </Button>
            ))}
          </div>
          {labelError ? <p id="label-error" className="mt-1 text-sm text-destructive-text">{lm(labelError)}</p> : null}
        </div>

        {FIELDS.map((field) => {
          const name = field.name;
          const error = isFieldErrorVisible(edits, state, name) ? state.fieldErrors?.[name]?.[0] : undefined;
          return (
            <div key={name} className={name === "address" ? "sm:col-span-2" : undefined}>
              <label htmlFor={name} className="mb-2 block text-sm font-medium">{t[field.labelKey]}</label>
              <Input
                id={name}
                name={name}
                autoComplete={field.autoComplete}
                value={values[name]}
                onChange={(event) => editField(name, event.target.value)}
                aria-invalid={Boolean(error)}
                aria-describedby={error ? `${name}-error` : undefined}
                required={field.required}
              />
              {error ? <p id={`${name}-error`} className="mt-1 text-sm text-destructive-text">{lm(error)}</p> : null}
            </div>
          );
        })}
      </div>

      <div className="mt-5">
        <LocationPicker
          initialLocation={address?.location ?? undefined}
          addressText={{ address: values.address, city: values.city }}
          onApplyAddress={(text) => editField("address", text)}
        />
      </div>

      {!address && !isFirst ? (
        <label className="mt-5 flex cursor-pointer items-center gap-3 text-sm">
          <input
            type="checkbox"
            name="makeDefault"
            value="true"
            checked={makeDefault}
            onChange={(event) => setMakeDefault(event.target.checked)}
            className="size-4 accent-primary"
          />
          {t.addressMakeDefault}
        </label>
      ) : null}

      {state.message && !state.success ? (
        <p role="alert" className="mt-5 rounded-md bg-destructive/10 p-3 text-sm text-destructive-text">
          {lm(state.message)}
        </p>
      ) : null}

      <div className="mt-5 flex flex-wrap gap-3">
        <Button type="submit" size="lg" disabled={pending}>
          <SaveIcon />
          {pending ? t.savingEllipsis : t.saveAddress}
        </Button>
        <Button type="button" variant="outline" size="lg" onClick={onCancel} disabled={pending}>
          {t.cancel}
        </Button>
      </div>
    </form>
  );
}
