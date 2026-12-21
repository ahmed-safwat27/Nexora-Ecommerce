import "server-only";

import { AddressError, saveAddressIfNew } from "@/lib/addresses/address-book";
import { sameCommittedAddress } from "@/lib/addresses/content";
import type { LocationFields } from "@/lib/addresses/location";
import { reportServerError } from "@/lib/observability";
import { prisma } from "@/lib/prisma";
import { addressBookSchema, shippingAddressSchema, type ShippingAddress } from "@/lib/validators";

/**
 * Outcome of the optional "save this address" request that can accompany an order (Phase 4E).
 * It is a closed set so the order page can only ever show one of five curated messages.
 * `differs` (Phase 4F): the request resolved to an order that already existed (an idempotent replay of the same
 * checkout key) whose committed address is not the one just submitted, so nothing was saved.
 */
export const CHECKOUT_SAVE_OUTCOMES = ["saved", "exists", "limit", "failed", "differs"] as const;
export type CheckoutSaveOutcome = (typeof CHECKOUT_SAVE_OUTCOMES)[number];

export function isCheckoutSaveOutcome(value: unknown): value is CheckoutSaveOutcome {
  return typeof value === "string" && (CHECKOUT_SAVE_OUTCOMES as readonly string[]).includes(value);
}

/**
 * Runs AFTER the order is committed and never throws: whatever happens here can neither undo nor change the
 * order or its snapshot. The address saved is the already-validated order address (never raw form input);
 * delivery notes are not part of it. Failures are logged without address contents.
 */
export async function saveCheckoutAddress(userId: string, address: ShippingAddress, fields: LocationFields): Promise<CheckoutSaveOutcome> {
  const parsed = addressBookSchema.safeParse({
    fullName: address.fullName,
    address: address.address,
    city: address.city,
    postalCode: address.postalCode,
    country: address.country,
    phone: address.phone,
  });
  if (!parsed.success) return "failed";
  try {
    const result = await saveAddressIfNew(userId, parsed.data, fields);
    return result.status === "created" ? "saved" : "exists";
  } catch (error) {
    if (error instanceof AddressError && error.code === "LIMIT_REACHED") return "limit";
    reportServerError("checkout.address_save_failed", { userId }, error);
    return "failed";
  }
}

/** The pin of a committed snapshot as the location fields the address book understands. */
function locationFieldsOf(address: ShippingAddress): LocationFields {
  if (address.latitude === undefined || address.longitude === undefined) return { state: "absent" };
  return {
    state: "valid",
    location: {
      latitude: address.latitude,
      longitude: address.longitude,
      ...(address.formattedAddress ? { formattedAddress: address.formattedAddress } : {}),
      ...(address.placeId ? { placeId: address.placeId } : {}),
    },
  };
}

/**
 * The opt-in save that accompanies an order, bound to the order the request RESOLVED to (Phase 4F).
 *
 * A checkout key makes `createOrder` idempotent: a repeated key returns the order that already exists, whose
 * address snapshot is immutable and may differ from what this request submitted (an interrupted response, then
 * an edited form). The submitted address must therefore never be saved on its own authority:
 *
 *   1. The committed snapshot is read back from the database, scoped to the signed-in customer.
 *   2. Only if the submitted address is, field for field, that snapshot (`sameCommittedAddress`) does the save
 *      proceed; otherwise nothing is saved and the outcome is `differs`.
 *   3. What is saved is built FROM the committed snapshot (pin included), so a saved address can never differ
 *      from the order it was saved for, whether the order was just created or this is a replay or a retry.
 *
 * A first request and a later retry of the same checkout can both save: the second finds it `exists`, and a
 * save that was interrupted or failed is completed by the retry. Never throws.
 */
export async function saveCheckoutAddressForOrder(userId: string, orderId: string, submitted: ShippingAddress): Promise<CheckoutSaveOutcome> {
  let committed: ShippingAddress | undefined;
  try {
    const order = await prisma.order.findFirst({ where: { id: orderId, userId }, select: { shippingAddress: true } });
    const parsed = order ? shippingAddressSchema.safeParse(order.shippingAddress) : undefined;
    committed = parsed?.success ? parsed.data : undefined;
  } catch (error) {
    reportServerError("checkout.address_save_failed", { userId, orderId }, error);
    return "failed";
  }
  if (!committed) return "failed";
  if (!sameCommittedAddress(submitted, committed)) return "differs";
  return saveCheckoutAddress(userId, committed, locationFieldsOf(committed));
}
