import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { auth } from "@/auth";
import { NewSupportRequestForm } from "@/components/support/new-support-request-form";
import { reportServerError } from "@/lib/observability";
import { formatMessage, getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";
import { prisma } from "@/lib/prisma";
import { SUPPORT_AUTO_REPLY_HOURS } from "@/lib/support";
import { listCustomerOrderOptions, type OrderOption } from "@/lib/support/queries";
import { isUuidString } from "@/lib/support/validation";

export async function generateMetadata(): Promise<Metadata> {
  return { title: getTranslations(await getLocale()).supportNewTitle };
}

export default async function NewSupportRequestPage() {
  const session = await auth();
  const locale = await getLocale();
  const t = getTranslations(locale);
  const userId = session?.user?.id;
  if (!isUuidString(userId)) redirect("/auth/signin?callbackUrl=/account/support/new");

  // The order list only feeds an optional selector: if it cannot be loaded the form still works without a related order.
  let orders: OrderOption[] = [];
  try {
    orders = await listCustomerOrderOptions(prisma, userId);
  } catch (error) {
    reportServerError("support.order_options_failed", {}, error);
  }

  return (
    <section className="max-w-2xl">
      <Link href="/account/support" className="text-sm text-primary-text underline-offset-4 hover:underline">{t.supportBackToList}</Link>
      <h2 className="mt-3 text-2xl font-bold">{t.supportNewTitle}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{t.supportNewIntro}</p>
      <p className="mt-1 text-sm text-muted-foreground">{formatMessage(t.supportHoursLabel, { hours: SUPPORT_AUTO_REPLY_HOURS[locale] })}</p>
      <div className="mt-6">
        <NewSupportRequestForm orders={orders} />
      </div>
    </section>
  );
}
