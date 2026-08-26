import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { auth } from "@/auth";
import { ProfileForm } from "@/components/account/profile-form";
import { prisma } from "@/lib/prisma";
import {
  shippingAddressSchema,
  type ProfileInput,
} from "@/lib/validators";

export const metadata: Metadata = { title: "My profile" };

export default async function ProfilePage() {
  const session = await auth();

  if (!session?.user?.id) {
    redirect("/auth/signin?callbackUrl=/account/profile");
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { name: true, email: true, address: true },
  });

  if (!user) {
    redirect("/auth/signin");
  }

  const savedAddress = shippingAddressSchema.safeParse(user.address);
  const profile: ProfileInput = {
    name: user.name ?? "",
    fullName: savedAddress.success ? savedAddress.data.fullName : user.name ?? "",
    address: savedAddress.success ? savedAddress.data.address : "",
    city: savedAddress.success ? savedAddress.data.city : "",
    postalCode: savedAddress.success ? savedAddress.data.postalCode : "",
    country: savedAddress.success ? savedAddress.data.country : "",
    phone: savedAddress.success ? savedAddress.data.phone : "",
  };

  return (
    <section>
      <div className="mb-6">
        <h2 className="text-2xl font-bold">Profile and delivery address</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Signed in as {user.email}. Your saved address is prefilled during checkout.
        </p>
      </div>
      <ProfileForm profile={profile} />
    </section>
  );
}
