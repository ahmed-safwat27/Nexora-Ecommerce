import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { findReturnOrderId } from "@/lib/payments/return-order";
import { getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";

export async function generateMetadata(): Promise<Metadata> { return { title: getTranslations(await getLocale()).paymobPaymentStatus }; }

/**
 * Where Paymob sends the customer's browser back to. This page is read-only: it only finds the customer's own order
 * and sends them to the order page, which shows the persisted payment state. A redirect is not proof of payment, so
 * nothing here ever writes to a payment or an order; only the authenticated webhook can confirm one.
 */
export default async function PaymobReturnPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await auth();
  if (!session?.user?.id) redirect("/auth/signin?callbackUrl=/account/orders");
  const orderId = await findReturnOrderId(session.user.id, await searchParams);
  if (!orderId) redirect("/account/orders");
  redirect(`/order/${orderId}`);
}
