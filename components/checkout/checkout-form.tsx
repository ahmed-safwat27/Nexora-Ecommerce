"use client";

import { useActionState } from "react";
import Image from "next/image";
import Link from "next/link";
import { LockKeyholeIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import ProductPrice from "@/components/shared/product/product-price";
import { LocationPicker } from "@/components/checkout/location-picker";
import {
  placeOrderAction,
  type CheckoutActionState,
} from "@/lib/actions/order.actions";
import type { CartItem, ShippingAddress, ShippingLocation } from "@/lib/validators";

type CheckoutFormProps = {
  address?: ShippingAddress;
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
  { name: "fullName", label: "Full name", autoComplete: "name" },
  { name: "address", label: "Street address", autoComplete: "street-address" },
  { name: "city", label: "City", autoComplete: "address-level2" },
  { name: "postalCode", label: "Postal code", autoComplete: "postal-code" },
  { name: "country", label: "Country", autoComplete: "country-name" },
  { name: "phone", label: "Phone number", autoComplete: "tel" },
] as const;

export function CheckoutForm({ address, cart, checkoutKey, paymobEnabled }: CheckoutFormProps) {
  const [state, formAction, pending] = useActionState(
    placeOrderAction,
    initialState,
  );

  return (
    <form action={formAction} className="grid gap-8 lg:grid-cols-3">
      <input type="hidden" name="checkoutKey" value={checkoutKey} />
      <input type="hidden" name="shippingMethod" value="STANDARD" />
      <div className="space-y-6 lg:col-span-2">
        <section className="rounded-2xl border bg-card p-5 sm:p-7">
          <div className="mb-6">
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-primary">Final review</p>
            <h1 className="mt-2 text-3xl font-black tracking-tight">Checkout</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Enter the address where you would like your order delivered.
            </p>
          </div>

          <div className="grid gap-5 sm:grid-cols-2">
            {fields.map((field, index) => {
              const error = state.fieldErrors?.[field.name]?.[0];

              return (
                <div
                  key={field.name}
                  className={index === 1 ? "sm:col-span-2" : undefined}
                >
                  <label
                    htmlFor={field.name}
                    className="mb-2 block text-sm font-medium"
                  >
                    {field.label}
                  </label>
                  <Input
                    id={field.name}
                    name={field.name}
                    autoComplete={field.autoComplete}
                    defaultValue={address?.[field.name] ?? ""}
                    aria-invalid={Boolean(error)}
                    aria-describedby={error ? `${field.name}-error` : undefined}
                    required
                  />
                  {error ? (
                    <p
                      id={`${field.name}-error`}
                      className="mt-1 text-sm text-destructive"
                    >
                      {error}
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>

          <div className="mt-6 space-y-2">
            <p className="text-sm font-medium">Delivery location</p>
            <p className="text-sm text-muted-foreground">
              Your written address above is required and always used for delivery. Refining the
              pin on a map is optional and only adds a more precise location for the courier.
            </p>
            <LocationPicker initialLocation={initialLocationFrom(address)} />
          </div>
        </section>

        <section className="rounded-xl border bg-card p-6">
          <h2 className="font-semibold">Shipping & payment</h2>
          <div className="mt-4 rounded-lg border bg-background p-4"><p className="font-medium">Standard shipping</p><p className="text-sm text-muted-foreground">The server calculates the cost from the current subtotal.</p></div>
          <h3 className="mt-6 text-sm font-semibold">Payment method</h3>
          <label className="mt-4 flex cursor-pointer items-start gap-3 rounded-lg border border-primary bg-primary/5 p-4">
            <input
              type="radio"
              name="paymentMethod"
              value="COD"
              defaultChecked
              className="mt-1 size-4 accent-primary"
            />
            <span>
              <span className="block font-medium">Cash on delivery</span>
              <span className="text-sm text-muted-foreground">
                Payment remains pending and is due when the order is delivered.
              </span>
            </span>
          </label>
          {paymobEnabled ? <label className="mt-3 flex cursor-pointer items-start gap-3 rounded-lg border p-4"><input type="radio" name="paymentMethod" value="PAYMOB" className="mt-1 size-4 accent-primary"/><span><span className="block font-medium">Pay online with Paymob</span><span className="text-sm text-muted-foreground">Continue to Paymob&apos;s hosted checkout. Payment is confirmed only by a verified callback.</span></span></label> : null}
        </section>

        <section className="rounded-xl border bg-card p-6">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="font-semibold">Items</h2>
            <Link href="/cart" className="text-sm font-medium hover:underline">
              Edit cart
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
                    {item.variantName} · {item.sku}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Quantity: {item.quantity}
                  </p>
                </div>
                <ProductPrice
                  value={(Number(item.price) * item.quantity).toFixed(2)}
                />
              </div>
            ))}
          </div>
        </section>
      </div>

      <aside>
        <div className="sticky top-6 rounded-xl border bg-card p-6">
          <h2 className="text-lg font-semibold">Order summary</h2>
          <dl className="mt-5 space-y-3 text-sm">
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Subtotal</dt>
              <dd><ProductPrice value={cart.subtotal} /></dd>
            </div>
            {cart.discountPrice !== "0.00" ? <div className="flex justify-between text-success"><dt>Discount{cart.couponCode ? ` (${cart.couponCode})` : ""}</dt><dd>-<ProductPrice value={cart.discountPrice} /></dd></div> : null}
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Shipping</dt>
              <dd><ProductPrice value={cart.shippingPrice} /></dd>
            </div>
            <div className="flex justify-between">
              <dt className="text-muted-foreground">Tax</dt>
              <dd><ProductPrice value={cart.taxPrice} /></dd>
            </div>
            <div className="flex justify-between border-t pt-3 text-base font-semibold">
              <dt>Total</dt>
              <dd><ProductPrice value={cart.totalPrice} /></dd>
            </div>
          </dl>

          {state.error ? (
            <p role="alert" className="mt-4 rounded-md bg-destructive/10 p-3 text-sm text-destructive">
              {state.error}
            </p>
          ) : null}

          <Button type="submit" size="lg" className="mt-5 w-full" disabled={pending}>
            <LockKeyholeIcon />
            {pending ? "Creating your order…" : "Place order"}
          </Button>
          <p className="mt-3 text-center text-xs text-muted-foreground">
            Prices and stock are verified again before the order is created.
          </p>
        </div>
      </aside>
    </form>
  );
}
