import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { CheckoutForm } from "@/components/checkout/checkout-form";
import { buildTrustedCheckoutSummary, CommerceError } from "@/lib/commerce/checkout";
import { getCheckoutAddressState } from "@/lib/addresses/address-book";
import { isPaymobEnabled } from "@/lib/payments";
import { getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";
export async function generateMetadata(): Promise<Metadata> { return { title: getTranslations(await getLocale()).checkoutTitle }; }
export default async function CheckoutPage() {
  const session = await auth(); if (!session?.user?.id) redirect("/auth/signin?callbackUrl=/checkout");
  let cart, addressState;
  // Independent reads, so they run in parallel. The address state holds the customer's OWN saved addresses
  // (scoped by the session user id), the default one selected; the legacy `User.address` is used only by a
  // customer with NO saved addresses (Phase 4E, see `getCheckoutAddressState`).
  try { [cart, addressState] = await Promise.all([buildTrustedCheckoutSummary(session.user.id), getCheckoutAddressState(session.user.id)]); }
  catch (error) { if (error instanceof CommerceError) redirect("/cart"); throw error; }
  return <CheckoutForm checkoutKey={randomUUID()} cart={cart} address={addressState.prefill} savedAddresses={addressState.addresses} initialSelectedAddressId={addressState.initialSelectedAddressId} paymobEnabled={isPaymobEnabled()} />;
}
