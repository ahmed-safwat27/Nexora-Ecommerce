"use server";

import { revalidatePath } from "next/cache";

import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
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

  const { name, ...address } = parsed.data;

  try {
    await prisma.user.update({
      where: { id: session.user.id },
      data: { name, address },
    });
  } catch (error) {
    reportServerError("account.profile_update_failed", { userId: session.user.id }, error);
    return {
      success: false,
      message: "Unable to update your profile right now. Please try again.",
    };
  }

  revalidatePath("/account/profile");
  return { success: true, message: "Profile updated successfully." };
}
