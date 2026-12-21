"use client";

import { useActionState, useCallback, useState } from "react";
import { CheckIcon, MapPinIcon, PencilIcon, PlusIcon, StarIcon, Trash2Icon } from "lucide-react";

import { AddressForm } from "@/components/account/address-form";
import { useT } from "@/components/shared/locale-provider";
import { Button } from "@/components/ui/button";
import {
  deleteAddressAction,
  setDefaultAddressAction,
  type AddressActionState,
} from "@/lib/actions/address.actions";
import type { AddressView } from "@/lib/addresses/mapping";
import { MAX_ADDRESSES_PER_USER } from "@/lib/validators";

const initialState: AddressActionState = {};

type Mode = { kind: "list" } | { kind: "add" } | { kind: "edit"; id: string };

function SetDefaultControl({ addressId }: { addressId: string }) {
  const { t, lm } = useT();
  const [state, formAction, pending] = useActionState(setDefaultAddressAction, initialState);
  return (
    <form action={formAction} className="contents">
      <input type="hidden" name="addressId" value={addressId} />
      <Button type="submit" variant="outline" size="sm" disabled={pending}>
        <StarIcon />
        {pending ? t.savingEllipsis : t.setAsDefault}
      </Button>
      {state.message && !state.success ? (
        <p role="alert" className="basis-full text-sm text-destructive-text">{lm(state.message)}</p>
      ) : null}
    </form>
  );
}

function DeleteControl({ addressId }: { addressId: string }) {
  const { t, lm } = useT();
  const [confirming, setConfirming] = useState(false);
  const [state, formAction, pending] = useActionState(deleteAddressAction, initialState);

  if (!confirming) {
    return (
      <>
        <Button type="button" variant="outline" size="sm" onClick={() => setConfirming(true)}>
          <Trash2Icon />
          {t.deleteAddressButton}
        </Button>
        {state.message && !state.success ? (
          <p role="alert" className="basis-full text-sm text-destructive-text">{lm(state.message)}</p>
        ) : null}
      </>
    );
  }

  return (
    <form action={formAction} role="group" aria-labelledby={`confirm-delete-${addressId}`} className="basis-full rounded-lg border bg-muted/50 p-4">
      <input type="hidden" name="addressId" value={addressId} />
      <p id={`confirm-delete-${addressId}`} className="text-sm font-medium">{t.confirmDeleteTitle}</p>
      <p className="mt-1 text-sm text-muted-foreground">{t.confirmDeleteBody}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="submit" variant="destructive" size="sm" disabled={pending}>
          {pending ? t.addressDeleting : t.confirmDeleteYes}
        </Button>
        {/* Focus starts on the safe choice. */}
        <Button type="button" variant="outline" size="sm" onClick={() => setConfirming(false)} disabled={pending} autoFocus>
          {t.keepAddress}
        </Button>
      </div>
      {state.message && !state.success ? (
        <p role="alert" className="mt-3 text-sm text-destructive-text">{lm(state.message)}</p>
      ) : null}
    </form>
  );
}

function AddressCard({ address, onEdit }: { address: AddressView; onEdit: () => void }) {
  const { t } = useT();
  // No label means "no label": a localized fallback is shown, never stored.
  const title = address.label ?? t.savedAddressFallback;
  return (
    <li className="rounded-xl border bg-card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="flex flex-wrap items-center gap-2 text-base font-semibold">
            <span className="break-words">{title}</span>
            {address.isDefault ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary-text">
                <CheckIcon className="size-3" aria-hidden="true" />
                {t.defaultLabel}
              </span>
            ) : null}
            {address.location ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
                <MapPinIcon className="size-3" aria-hidden="true" />
                {t.addressPinSaved}
              </span>
            ) : null}
          </h3>
          <address className="mt-2 space-y-0.5 text-sm not-italic text-muted-foreground">
            <p className="font-medium text-foreground">{address.fullName}</p>
            <p>{address.address}</p>
            <p>{address.city}, {address.postalCode}</p>
            <p>{address.country}</p>
            {address.phone ? <p dir="ltr" className="text-start">{address.phone}</p> : null}
          </address>
        </div>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onEdit}>
          <PencilIcon />
          {t.editAction}
        </Button>
        {!address.isDefault ? <SetDefaultControl addressId={address.id} /> : null}
        <DeleteControl addressId={address.id} />
      </div>
    </li>
  );
}

export function AddressBook({ addresses, defaultFullName }: { addresses: AddressView[]; defaultFullName: string }) {
  const { t, lm } = useT();
  const [mode, setMode] = useState<Mode>({ kind: "list" });
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const atLimit = addresses.length >= MAX_ADDRESSES_PER_USER;

  const handleDone = useCallback((message: string) => {
    setNotice(message);
    setMode({ kind: "list" });
  }, []);
  const handleCancel = useCallback(() => setMode({ kind: "list" }), []);

  const editing = mode.kind === "edit" ? addresses.find((address) => address.id === mode.id) : undefined;

  return (
    <section>
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold">{t.addressBookTitle}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{t.addressBookIntro}</p>
        </div>
        {mode.kind === "list" && !atLimit ? (
          <Button type="button" onClick={() => { setNotice(undefined); setMode({ kind: "add" }); }}>
            <PlusIcon />
            {t.addAddress}
          </Button>
        ) : null}
      </div>

      {/* Always rendered so assistive technology announces a message when it appears. */}
      <div role="status" aria-live="polite">
        {notice ? <p className="mb-4 rounded-md bg-success/10 p-3 text-sm text-success-text">{lm(notice)}</p> : null}
      </div>

      {mode.kind === "list" && atLimit ? (
        <p className="mb-4 rounded-md bg-muted p-3 text-sm text-muted-foreground">{t.srvAddressLimitReached}</p>
      ) : null}

      {mode.kind === "add" ? (
        <AddressForm key="add" isFirst={addresses.length === 0} defaultFullName={defaultFullName} onDone={handleDone} onCancel={handleCancel} />
      ) : null}
      {mode.kind === "edit" && editing ? (
        <AddressForm key={editing.id} address={editing} isFirst={false} onDone={handleDone} onCancel={handleCancel} />
      ) : null}

      {mode.kind === "list" || mode.kind === "edit" ? (
        addresses.length === 0 ? (
          <div className="rounded-xl border border-dashed p-10 text-center">
            <MapPinIcon className="mx-auto size-8 text-muted-foreground" aria-hidden="true" />
            <h3 className="mt-3 text-base font-semibold">{t.noAddressesTitle}</h3>
            <p className="mt-1 text-sm text-muted-foreground">{t.noAddressesBody}</p>
          </div>
        ) : (
          <ul aria-label={t.addressListLabel} className={`grid gap-4 ${mode.kind === "edit" ? "mt-6" : ""}`}>
            {addresses.map((address) => (
              <AddressCard key={address.id} address={address} onEdit={() => { setNotice(undefined); setMode({ kind: "edit", id: address.id }); }} />
            ))}
          </ul>
        )
      ) : null}
    </section>
  );
}
