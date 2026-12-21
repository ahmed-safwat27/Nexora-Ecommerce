"use client";

import { startTransition, useActionState, useEffect, useReducer, useRef, useState, type FormEvent } from "react";
import Image from "next/image";
import Link from "next/link";
import { LockKeyholeIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import ProductPrice from "@/components/shared/product/product-price";
import { LocationPicker } from "@/components/checkout/location-picker";
import { SavedAddressPicker } from "@/components/checkout/saved-address-picker";
import { Textarea } from "@/components/ui/textarea";
import type { AddressView } from "@/lib/addresses/mapping";
import { DELIVERY_NOTES_MAX_LENGTH } from "@/lib/validators";
import { addressViewValues, canOfferSave, isEditedFromSaved, locationOfAddress, NEW_ADDRESS_VALUES } from "@/lib/checkout/saved-addresses";
import {
  placeOrderAction,
  type CheckoutActionState,
} from "@/lib/actions/order.actions";
import {
  checkoutFormReducer,
  firstInvalidField,
  initialCheckoutValues,
  isFieldErrorVisible,
  recordFieldEdit,
  resolvePaymentMethod,
  type CheckoutPaymentMethod,
  type CheckoutTextField,
  type FieldEdits,
} from "@/lib/checkout/form-state";
import type { CartItem, ShippingAddress, ShippingLocation } from "@/lib/validators";
import { useT } from "@/components/shared/locale-provider";
import { formatMessage } from "@/lib/i18n";
import { formatNumber } from "@/lib/format";

type CheckoutFormProps = {
  /** Pre-fill: the default saved address, or (only for a customer with no saved addresses) the legacy address. */
  address?: ShippingAddress;
  /** The customer's own saved addresses, default first. Empty or absent: the pre-4E single-address behavior. */
  savedAddresses?: readonly AddressView[];
  /** Which saved address `address` was taken from; `null`/absent when none. */
  initialSelectedAddressId?: string | null;
  checkoutKey: string;
  paymobEnabled: boolean;
  cart: {
    items: CartItem[];
    subtotal: string;
    discountPrice: string;
    currency: string;
    couponCode: string | null;
    shippingPrice: string;
    taxPrice: string;
    totalPrice: string;
  };
};

const initialState: CheckoutActionState = {};

function initialLocationFrom(address?: ShippingAddress): ShippingLocation | undefined {
  if (address?.latitude === undefined || address?.longitude === undefined) return undefined;
  return {
    latitude: address.latitude,
    longitude: address.longitude,
    formattedAddress: address.formattedAddress,
    placeId: address.placeId,
  };
}

const fields = [
  { name: "fullName", labelKey: "fullName", autoComplete: "name" },
  { name: "address", labelKey: "streetAddress", autoComplete: "street-address" },
  { name: "city", labelKey: "cityLabel", autoComplete: "address-level2" },
  { name: "postalCode", labelKey: "postalCode", autoComplete: "postal-code" },
  { name: "country", labelKey: "countryLabel", autoComplete: "country-name" },
  { name: "phone", labelKey: "phoneNumber", autoComplete: "tel" },
] as const;

export function CheckoutForm({ address, savedAddresses = [], initialSelectedAddressId = null, cart, checkoutKey, paymobEnabled }: CheckoutFormProps) {
  const { t, locale, lm } = useT();
  const [state, formAction, pending] = useActionState(
    placeOrderAction,
    initialState,
  );
  // Stable for the life of this form: a failed attempt must retry with the SAME
  // key (a new one could create a duplicate order, or, after a payment-start
  // failure that already saved the order, miss the saved order entirely).
  const [stableCheckoutKey] = useState(checkoutKey);
  // The one state model for everything the customer can edit (see
  // `lib/checkout/form-state.ts`). Server results never write into it, so a
  // failed submission cannot clear, reset or overwrite any value. The echo in
  // `state.values` only seeds it, for a result rendered before hydration.
  const [values, dispatch] = useReducer(checkoutFormReducer, null, () => initialCheckoutValues(address, state.values));
  const [edits, setEdits] = useState<FieldEdits | undefined>(undefined);
  // Phase 4E. `selectedId` says which saved address the form was filled from (`null`: a new or legacy address).
  // The map picker is re-created (new key, new seed pin) on EVERY selection change, so its pin, its confirmed
  // snapshot and any in-flight geocoding always belong to the address now in the form, never to the previous one.
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedAddressId);
  const [pickerSeed, setPickerSeed] = useState(() => ({ epoch: 0, location: initialLocationFrom(address) }));
  // Saving is opt-in and never pre-checked; it is reset on every selection change.
  const [saveAddress, setSaveAddress] = useState(false);
  const selectedAddress = savedAddresses.find((candidate) => candidate.id === selectedId);
  const edited = selectedAddress ? isEditedFromSaved(values, selectedAddress) : false;
  const offerSave = canOfferSave(values, savedAddresses);
  const formRef = useRef<HTMLFormElement>(null);
  // `pending` only changes after React re-renders, so submits fired within the
  // same tick (a fast double Enter or double click) would all see `false`. This
  // flag closes that window synchronously and is released when `pending` settles.
  const submittingRef = useRef(false);
  const paymentMethod = resolvePaymentMethod(values.paymentMethod, paymobEnabled);
  // The map picker reads street and city from the same model.
  const addressText = { address: values.address, city: values.city };

  function editField(field: CheckoutTextField, value: string) {
    dispatch({ type: "edit", field, value });
    // The error described the submitted value; once it is edited it is stale.
    setEdits((current) => recordFieldEdit(current, state, field));
  }

  function chooseAddress(choice: AddressView | null) {
    const next = choice ? addressViewValues(choice) : NEW_ADDRESS_VALUES;
    dispatch({ type: "applyAddress", values: next });
    setSelectedId(choice?.id ?? null);
    setPickerSeed((current) => ({ epoch: current.epoch + 1, location: choice ? locationOfAddress(choice) : undefined }));
    setSaveAddress(false);
    // Server errors described the previous values; they no longer apply to any replaced field.
    setEdits((current) => (Object.keys(next) as CheckoutTextField[]).reduce<FieldEdits | undefined>((acc, field) => recordFieldEdit(acc, state, field), current));
  }

  function selectPayment(method: CheckoutPaymentMethod) {
    dispatch({ type: "selectPayment", method });
  }

  // React resets a <form action> after every action settles, which would wipe
  // uncontrolled fields and snap the payment radio back to COD even though the
  // model says otherwise. So the submit is taken over here: the action still
  // runs through useActionState (pending state, idempotency key, server
  // validation all unchanged) but no automatic form reset ever happens. The
  // `action` prop stays as the fallback for a submit made before hydration.
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || submittingRef.current) return; // duplicate-submit guard on top of the disabled button
    submittingRef.current = true;
    const data = new FormData(event.currentTarget);
    startTransition(() => formAction(data));
  }

  useEffect(() => {
    if (!pending) submittingRef.current = false;
  }, [pending]);

  // Move focus to the first field the server rejected, once per result.
  useEffect(() => {
    const first = firstInvalidField(state.fieldErrors);
    if (!first) return;
    const element = formRef.current?.elements.namedItem(first);
    if (element instanceof HTMLElement) element.focus();
  }, [state]);

  return (
    <form ref={formRef} action={formAction} onSubmit={handleSubmit} className="grid grid-cols-1 gap-8 lg:grid-cols-3">
      <input type="hidden" name="checkoutKey" value={stableCheckoutKey} />
      <input type="hidden" name="shippingMethod" value="STANDARD" />
      <input type="hidden" name="savedAddressId" value={selectedId ?? ""} />
      <div className="space-y-6 lg:col-span-2">
        <section className="rounded-2xl border bg-card p-5 sm:p-7">
          <div className="mb-6">
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-primary-text">{t.finalReview}</p>
            <h1 className="mt-2 text-3xl font-black tracking-tight">{t.checkoutTitle}</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {t.checkoutIntro}
            </p>
          </div>

          {savedAddresses.length > 0 ? (
            <div className="mb-6">
              <SavedAddressPicker addresses={savedAddresses} selectedId={selectedId} onSelect={chooseAddress} edited={edited} />
            </div>
          ) : null}

          <div className="grid gap-5 sm:grid-cols-2">
            {fields.map((field, index) => {
              const name = field.name;
              const error = isFieldErrorVisible(edits, state, name) ? state.fieldErrors?.[name]?.[0] : undefined;

              return (
                <div
                  key={field.name}
                  className={index === 1 ? "sm:col-span-2" : undefined}
                >
                  <label
                    htmlFor={field.name}
                    className="mb-2 block text-sm font-medium"
                  >
                    {t[field.labelKey]}
                  </label>
                  <Input
                    id={field.name}
                    name={field.name}
                    autoComplete={field.autoComplete}
                    value={values[name]}
                    onChange={(event) => editField(name, event.target.value)}
                    aria-invalid={Boolean(error)}
                    aria-describedby={error ? `${field.name}-error` : undefined}
                    required
                  />
                  {error ? (
                    <p
                      id={`${field.name}-error`}
                      className="mt-1 text-sm text-destructive-text"
                    >
                      {lm(error)}
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>

          <div className="mt-5">
            <label htmlFor="deliveryNotes" className="mb-2 block text-sm font-medium">{t.deliveryNotesLabel}</label>
            <Textarea
              id="deliveryNotes"
              name="deliveryNotes"
              dir="auto"
              rows={3}
              maxLength={DELIVERY_NOTES_MAX_LENGTH}
              value={values.deliveryNotes}
              onChange={(event) => editField("deliveryNotes", event.target.value)}
              aria-invalid={Boolean(isFieldErrorVisible(edits, state, "deliveryNotes") && state.fieldErrors?.deliveryNotes?.[0])}
              aria-describedby={`deliveryNotes-help${isFieldErrorVisible(edits, state, "deliveryNotes") && state.fieldErrors?.deliveryNotes?.[0] ? " deliveryNotes-error" : ""}`}
              className="min-h-20"
            />
            <p id="deliveryNotes-help" className="mt-1 text-xs text-muted-foreground">{t.deliveryNotesHelp}</p>
            {isFieldErrorVisible(edits, state, "deliveryNotes") && state.fieldErrors?.deliveryNotes?.[0] ? (
              <p id="deliveryNotes-error" className="mt-1 text-sm text-destructive-text">{lm(state.fieldErrors.deliveryNotes[0])}</p>
            ) : null}
          </div>

          <div className="mt-6 space-y-2">
            <p className="text-sm font-medium">{t.deliveryLocation}</p>
            <p className="text-sm text-muted-foreground">
              {t.deliveryLocationHelp}
            </p>
            <LocationPicker
              key={pickerSeed.epoch}
              initialLocation={pickerSeed.location}
              addressText={addressText}
              onApplyAddress={(text) => editField("address", text)}
            />
          </div>

          {offerSave ? (
            <label className="mt-6 flex cursor-pointer items-start gap-3 rounded-lg border p-4">
              <input
                type="checkbox"
                name="saveAddress"
                value="true"
                checked={saveAddress}
                onChange={(event) => setSaveAddress(event.target.checked)}
                className="mt-1 size-4 accent-primary"
              />
              <span className="text-sm">
                <span className="block font-medium">{t.saveAddressToBook}</span>
                <span className="block text-muted-foreground">{t.saveAddressToBookHelp}</span>
              </span>
            </label>
          ) : null}
        </section>

        <section className="rounded-xl border bg-card p-6">
          <h2 className="font-semibold">{t.shippingAndPayment}</h2>
          <div className="mt-4 rounded-lg border bg-background p-4"><p className="font-medium">{t.standardShipping}</p><p className="text-sm text-muted-foreground">{t.shippingServerCalculated}</p></div>
          <h3 className="mt-6 text-sm font-semibold">{t.paymentMethod}</h3>
          <label className={`mt-4 flex cursor-pointer items-start gap-3 rounded-lg border p-4 ${paymentMethod === "COD" ? "border-primary bg-primary/5" : ""}`}>
            <input
              type="radio"
              name="paymentMethod"
              value="COD"
              checked={paymentMethod === "COD"}
              onChange={() => selectPayment("COD")}
              className="mt-1 size-4 accent-primary"
            />
            <span>
              <span className="block font-medium">{t.cashOnDelivery}</span>
              <span className="text-sm text-muted-foreground">
                {t.codText}
              </span>
            </span>
          </label>
          {paymobEnabled ? (
            <label className={`mt-3 flex cursor-pointer items-start gap-3 rounded-lg border p-4 ${paymentMethod === "PAYMOB" ? "border-primary bg-primary/5" : ""}`}>
              <input
                type="radio"
                name="paymentMethod"
                value="PAYMOB"
                checked={paymentMethod === "PAYMOB"}
                onChange={() => selectPayment("PAYMOB")}
                className="mt-1 size-4 accent-primary"
              />
              <span>
                <span className="block font-medium">{t.payOnlinePaymob}</span>
                <span className="text-sm text-muted-foreground">{t.paymobText}</span>
              </span>
            </label>
          ) : null}
        </section>

        <section className="rounded-xl border bg-card p-6">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="font-semibold">{t.itemsHeading}</h2>
            <Link href="/cart" className="text-sm font-medium hover:underline">
              {t.editCart}
            </Link>
          </div>
          <div className="space-y-4">
            {cart.items.map((item) => (
              <div key={item.variantId} className="flex items-center gap-4">
                <div className="relative size-16 overflow-hidden rounded-md bg-muted">
                  <Image
                    src={item.image}
                    alt={item.name}
                    fill
                    sizes="64px"
                    className="object-cover"
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{item.name}</p>
                  <p className="text-sm text-muted-foreground">
                    {item.variantName} · <bdi dir="ltr">{item.sku}</bdi>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {formatMessage(t.quantityColon, { count: formatNumber(locale, item.quantity) })}
                  </p>
                </div>
                <ProductPrice locale={locale}
                  value={(Number(item.price) * item.quantity).toFixed(2)}
                />
              </div>
            ))}
          </div>
        </section>
      </div>

      <aside>
        <div className="sticky top-6 rounded-xl border bg-card p-6">
          <h2 className="text-lg font-semibold">{t.orderSummary}</h2>
          <dl className="mt-5 space-y-3 text-sm">
            <div className="flex justify-between">
              <dt className="text-muted-foreground">{t.subtotal}</dt>
              <dd><ProductPrice locale={locale} value={cart.subtotal} /></dd>
            </div>
            {cart.discountPrice !== "0.00" ? <div className="flex justify-between text-success-text"><dt>{t.discount}{cart.couponCode ? ` (${cart.couponCode})` : ""}</dt><dd>-<ProductPrice locale={locale} value={cart.discountPrice} /></dd></div> : null}
            <div className="flex justify-between">
              <dt className="text-muted-foreground">{t.shipping}</dt>
              <dd><ProductPrice locale={locale} value={cart.shippingPrice} /></dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-muted-foreground">{t.tax}</dt>
              <dd><ProductPrice locale={locale} value={cart.taxPrice} /></dd>
            </div>
            <div className="flex justify-between border-t pt-3 text-base font-semibold">
              <dt>{t.total}</dt>
              <dd><ProductPrice locale={locale} value={cart.totalPrice} /></dd>
            </div>
          </dl>

          {state.error ? (
            <p role="alert" className="mt-4 rounded-md bg-destructive/10 p-3 text-sm text-destructive-text">
              {lm(state.error)}
            </p>
          ) : null}

          <Button type="submit" size="lg" className="mt-5 w-full" disabled={pending}>
            <LockKeyholeIcon />
            {pending ? t.creatingOrder : t.placeOrder}
          </Button>
          <p className="mt-3 text-center text-xs text-muted-foreground">
            {t.pricesStockVerifiedBeforeOrder}
          </p>
        </div>
      </aside>
    </form>
  );
}
