import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { auth } from "@/auth";
import { ProfileForm } from "@/components/account/profile-form";
import { getSavedAddress } from "@/lib/addresses/address-book";
import { prisma } from "@/lib/prisma";
import { formatMessage, getTranslations } from "@/lib/i18n";
import { isolateLtr } from "@/lib/format";
import { getLocale } from "@/lib/i18n-server";
import type { ProfileInput } from "@/lib/validators";

export async function generateMetadata(): Promise<Metadata> {
  return { title: getTranslations(await getLocale()).myProfile };
}

export default async function ProfilePage() {
  const session = await auth();
  const t = getTranslations(await getLocale());

  if (!session?.user?.id) {
    redirect("/auth/signin?callbackUrl=/account/profile");
  }

  const [user, savedAddress] = await Promise.all([
    prisma.user.findUnique({
      where: { id: session.user.id },
      select: { name: true, email: true },
    }),
    // The default address from the address book; legacy `User.address` only if there is none.
    getSavedAddress(session.user.id),
  ]);

  if (!user) {
    redirect("/auth/signin");
  }

  const profile: ProfileInput = {
    name: user.name ?? "",
    fullName: savedAddress?.fullName ?? user.name ?? "",
    address: savedAddress?.address ?? "",
    city: savedAddress?.city ?? "",
    postalCode: savedAddress?.postalCode ?? "",
    country: savedAddress?.country ?? "",
    phone: savedAddress?.phone ?? "",
  };

  return (
    <section>
      <div className="mb-6">
        <h2 className="text-2xl font-bold">{t.profileAndAddress}</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {formatMessage(t.signedInAs, { email: isolateLtr(user.email) })}
        </p>
      </div>
      <ProfileForm profile={profile} />
    </section>
  );
}
