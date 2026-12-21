"use server";

import { revalidatePath } from "next/cache";

import { auth } from "@/auth";
import { saveProfileAddress } from "@/lib/addresses/address-book";
import { readLocationFields } from "@/lib/addresses/location";
import { reportServerError } from "@/lib/observability";
import { profileSchema } from "@/lib/validators";

export type ProfileActionState = {
  success?: boolean;
  message?: string;
  fieldErrors?: Record<string, string[]>;
};

export async function updateProfileAction(
  _previousState: ProfileActionState,
  formData: FormData,
): Promise<ProfileActionState> {
  const session = await auth();

  if (!session?.user?.id) {
    return { success: false, message: "Please sign in to update your profile." };
  }

  const parsed = profileSchema.safeParse({
    name: formData.get("name"),
    fullName: formData.get("fullName"),
    address: formData.get("address"),
    city: formData.get("city"),
    postalCode: formData.get("postalCode"),
    country: formData.get("country"),
    phone: formData.get("phone"),
  });

  if (!parsed.success) {
    return {
      success: false,
      message: "Please correct the highlighted fields.",
      fieldErrors: parsed.error.flatten().fieldErrors,
    };
  }

  const { name, fullName, address, city, postalCode, country, phone } = parsed.data;

  try {
    // The name stays on the user; the address is saved to the DEFAULT address row (updated in place,
    // never duplicated). This form has no map fields, so the stored pin is kept while street and city
    // are unchanged and cleared when either changes (see lib/addresses/location.ts).
    await saveProfileAddress(
      session.user.id,
      name,
      { fullName, address, city, postalCode, country, phone },
      readLocationFields(formData),
    );
  } catch (error) {
    reportServerError("account.profile_update_failed", { userId: session.user.id }, error);
    return {
      success: false,
      message: "Unable to update your profile right now. Please try again.",
    };
  }

  revalidatePath("/account/profile");
  revalidatePath("/account/addresses");
  revalidatePath("/checkout");
  return { success: true, message: "Profile updated successfully." };
}
