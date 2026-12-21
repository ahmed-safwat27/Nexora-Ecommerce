import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { auth } from "@/auth";
import { AddressBook } from "@/components/account/address-book";
import { listAddresses } from "@/lib/addresses/address-book";
import { getTranslations } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";
import { prisma } from "@/lib/prisma";

export async function generateMetadata(): Promise<Metadata> {
  return { title: getTranslations(await getLocale()).addressBookTitle };
}

export default async function AddressesPage() {
  const session = await auth();

  if (!session?.user?.id) {
    redirect("/auth/signin?callbackUrl=/account/addresses");
  }

  // Scoped to the signed-in user: the owner id comes from the session, never from the request.
  const [addresses, user] = await Promise.all([
    listAddresses(session.user.id),
    prisma.user.findUnique({ where: { id: session.user.id }, select: { name: true } }),
  ]);

  return <AddressBook addresses={addresses} defaultFullName={user?.name ?? ""} />;
}
