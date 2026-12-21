"use client";

import { MapPinnedIcon } from "lucide-react";

import { useT } from "@/components/shared/locale-provider";
import type { AddressView } from "@/lib/addresses/mapping";

type SavedAddressPickerProps = {
  addresses: readonly AddressView[];
  /** The id of the selected saved address, or `null` for "use a new address". */
  selectedId: string | null;
  /** The customer changed the selection. `null` means "use a new address". */
  onSelect: (address: AddressView | null) => void;
  /** The selected address was edited in the form (the saved record is unchanged). */
  edited: boolean;
};

/**
 * Choose among the customer's saved addresses at checkout (Phase 4E).
 *
 * Purely a selection control: it renders what the server sent and reports the customer's choice. Choosing
 * fills the form (and its map pin) through `CheckoutForm`; nothing here writes to the address book, and the
 * radios carry no `name`-bound meaning for the server (the submitted `savedAddressId` is a separate hidden
 * input, re-validated against the signed-in customer on every order).
 */
export function SavedAddressPicker({ addresses, selectedId, onSelect, edited }: SavedAddressPickerProps) {
  const { t } = useT();
  const optionClass = (selected: boolean) =>
    `flex cursor-pointer items-start gap-3 rounded-lg border p-4 transition-colors focus-within:ring-3 focus-within:ring-ring/25 ${selected ? "border-primary bg-primary/5" : "hover:bg-muted/40"}`;

  return (
    <fieldset className="space-y-3">
      <legend className="text-sm font-medium">{t.savedAddressesHeading}</legend>
      <p className="text-sm text-muted-foreground">{t.savedAddressesHelp}</p>
      <div role="radiogroup" aria-label={t.savedAddressesListLabel} className="grid gap-3 sm:grid-cols-2">
        {addresses.map((address) => {
          const selected = selectedId === address.id;
          return (
            <label key={address.id} className={optionClass(selected)}>
              <input
                type="radio"
                name="addressChoice"
                value={address.id}
                checked={selected}
                onChange={() => onSelect(address)}
                className="mt-1 size-4 accent-primary"
              />
              <span className="min-w-0 flex-1 text-sm">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-medium" dir="auto">{address.label ?? t.savedAddressFallback}</span>
                  {address.isDefault ? <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary-text">{t.defaultLabel}</span> : null}
                </span>
                <span className="mt-1 block text-muted-foreground" dir="auto">{address.fullName}</span>
                <span className="block break-words text-muted-foreground" dir="auto">{address.address}</span>
                <span className="block text-muted-foreground" dir="auto">{address.city}, {address.postalCode}</span>
                {address.location ? (
                  <span className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
                    <MapPinnedIcon className="size-3.5" aria-hidden="true" />
                    {t.addressPinSaved}
                  </span>
                ) : null}
              </span>
            </label>
          );
        })}
        <label className={optionClass(selectedId === null)}>
          <input
            type="radio"
            name="addressChoice"
            value=""
            checked={selectedId === null}
            onChange={() => onSelect(null)}
            className="mt-1 size-4 accent-primary"
          />
          <span className="text-sm">
            <span className="block font-medium">{t.useNewAddress}</span>
            <span className="block text-muted-foreground">{t.useNewAddressHelp}</span>
          </span>
        </label>
      </div>
      {edited ? <p role="status" className="rounded-md bg-muted p-3 text-sm text-muted-foreground">{t.editedForThisOrder}</p> : null}
    </fieldset>
  );
}
