import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { CheckoutForm } from "@/components/checkout/checkout-form";
import { buildTrustedCheckoutSummary, CommerceError } from "@/lib/commerce/checkout";
import { prisma } from "@/lib/prisma";
import { isPaymobEnabled } from "@/lib/payments";
import { shippingAddressSchema } from "@/lib/validators";
export const metadata: Metadata = { title: "Checkout" };
export default async function CheckoutPage() {
  const session = await auth(); if (!session?.user?.id) redirect("/auth/signin?callbackUrl=/checkout");
  let cart, user;
  // Independent reads — the checkout summary doesn't depend on the saved
  // address or vice versa — so they run in parallel instead of one
  // waiting on the other.
  try { [cart, user] = await Promise.all([buildTrustedCheckoutSummary(session.user.id), prisma.user.findUnique({ where: { id: session.user.id }, select: { address: true } })]); }
  catch (error) { if (error instanceof CommerceError) redirect("/cart"); throw error; }
  const savedAddress = shippingAddressSchema.safeParse(user?.address);
  return <CheckoutForm checkoutKey={randomUUID()} cart={cart} address={savedAddress.success ? savedAddress.data : undefined} paymobEnabled={isPaymobEnabled()} />;
}
