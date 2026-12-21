"use server";

import { revalidatePath } from "next/cache";

import { auth } from "@/auth";
import {
  AddressError,
  createAddress,
  deleteAddress,
  setDefaultAddress,
  updateAddress,
} from "@/lib/addresses/address-book";
import { readLocationFields } from "@/lib/addresses/location";
import { reportServerError } from "@/lib/observability";
import { addressBookSchema, addressIdSchema } from "@/lib/validators";

/**
 * Address book Server Actions (Phase 4D).
 *
 * SECURITY
 * - Every action authenticates first and takes the owner id ONLY from the server session. A `userId`
 *   (or any other field) in the submitted form is never read.
 * - The address id from the form is validated as a UUID and then used only together with the session
 *   user id inside `lib/addresses/address-book.ts`, so another customer's id matches nothing.
 * - Results are curated messages. Database errors, stack traces and address contents are never
 *   returned; failures are logged through `reportServerError` (event, user id, error class, short code).
 */

export type AddressActionState = {
  success?: boolean;
  message?: string;
  fieldErrors?: Record<string, string[]>;
  /** The saved address id, so the UI can refer to the row that was just created or changed. */
  addressId?: string;
};

const SIGN_IN = "Please sign in to manage your addresses.";
const CORRECT_FIELDS = "Please correct the highlighted fields.";

async function sessionUserId(): Promise<string | undefined> {
  const session = await auth();
  return session?.user?.id;
}

function revalidateAddressPaths() {
  revalidatePath("/account/addresses");
  revalidatePath("/account/profile");
  revalidatePath("/checkout");
}

function describeFailure(event: string, userId: string, error: unknown, fallback: string): AddressActionState {
  if (error instanceof AddressError) {
    return {
      success: false,
      message:
        error.code === "LIMIT_REACHED"
          ? "You can save up to 10 addresses. Delete one to add another."
          : "We couldn't find that address.",
    };
  }
  // Unique violation on the one-default-per-user index: only reachable if two requests raced past the
  // per-user lock, so ask the customer to retry.
  if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
    return { success: false, message: "Your addresses changed at the same time. Please try again." };
  }
  reportServerError(event, { userId }, error);
  return { success: false, message: fallback };
}

function parseAddressForm(formData: FormData) {
  return addressBookSchema.safeParse({
    label: formData.get("label"),
    fullName: formData.get("fullName"),
    address: formData.get("address"),
    city: formData.get("city"),
    postalCode: formData.get("postalCode"),
    country: formData.get("country"),
    phone: formData.get("phone"),
  });
}

export async function createAddressAction(_previous: AddressActionState, formData: FormData): Promise<AddressActionState> {
  const userId = await sessionUserId();
  if (!userId) return { success: false, message: SIGN_IN };

  const parsed = parseAddressForm(formData);
  if (!parsed.success) {
    return { success: false, message: CORRECT_FIELDS, fieldErrors: parsed.error.flatten().fieldErrors };
  }

  try {
    const created = await createAddress(userId, parsed.data, {
      fields: readLocationFields(formData),
      makeDefault: formData.get("makeDefault") === "true",
    });
    revalidateAddressPaths();
    return { success: true, message: "Address saved.", addressId: created.id };
  } catch (error) {
    return describeFailure("account.address_create_failed", userId, error, "Unable to save your address right now. Please try again.");
  }
}

export async function updateAddressAction(_previous: AddressActionState, formData: FormData): Promise<AddressActionState> {
  const userId = await sessionUserId();
  if (!userId) return { success: false, message: SIGN_IN };

  const id = addressIdSchema.safeParse(formData.get("addressId"));
  if (!id.success) return { success: false, message: "We couldn't find that address." };

  const parsed = parseAddressForm(formData);
  if (!parsed.success) {
    return { success: false, message: CORRECT_FIELDS, fieldErrors: parsed.error.flatten().fieldErrors };
  }

  try {
    const updated = await updateAddress(userId, id.data, parsed.data, readLocationFields(formData));
    revalidateAddressPaths();
    return { success: true, message: "Address updated.", addressId: updated.id };
  } catch (error) {
    return describeFailure("account.address_update_failed", userId, error, "Unable to save your address right now. Please try again.");
  }
}

export async function deleteAddressAction(_previous: AddressActionState, formData: FormData): Promise<AddressActionState> {
  const userId = await sessionUserId();
  if (!userId) return { success: false, message: SIGN_IN };

  const id = addressIdSchema.safeParse(formData.get("addressId"));
  if (!id.success) return { success: false, message: "We couldn't find that address." };

  try {
    await deleteAddress(userId, id.data);
    revalidateAddressPaths();
    return { success: true, message: "Address deleted." };
  } catch (error) {
    return describeFailure("account.address_delete_failed", userId, error, "Unable to delete your address right now. Please try again.");
  }
}

export async function setDefaultAddressAction(_previous: AddressActionState, formData: FormData): Promise<AddressActionState> {
  const userId = await sessionUserId();
  if (!userId) return { success: false, message: SIGN_IN };

  const id = addressIdSchema.safeParse(formData.get("addressId"));
  if (!id.success) return { success: false, message: "We couldn't find that address." };

  try {
    await setDefaultAddress(userId, id.data);
    revalidateAddressPaths();
    return { success: true, message: "Default address updated.", addressId: id.data };
  } catch (error) {
    return describeFailure("account.address_default_failed", userId, error, "Unable to change your default address right now. Please try again.");
  }
}
