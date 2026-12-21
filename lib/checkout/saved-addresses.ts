import { findDuplicateAddress } from "@/lib/addresses/content";
import type { AddressView } from "@/lib/addresses/mapping";
import { CHECKOUT_ADDRESS_FIELDS, type CheckoutAddressField } from "@/lib/checkout/form-state";
import type { ShippingAddress, ShippingLocation } from "@/lib/validators";

/**
 * Saved-address selection for checkout (Phase 4E). Pure and dependency-light so the server page and the
 * client form share one definition.
 *
 * `AddressView` is what the server already sends to the browser for the Address Book: no user id, no dates.
 * The customer's CHOICE among these is only a convenience for filling the form: the server never trusts the
 * submitted contents or id (see `placeOrderAction`): it re-validates every field and re-checks that a
 * submitted saved-address id belongs to the signed-in customer.
 */

export type AddressFieldValues = Record<CheckoutAddressField, string>;

/** "Use a new address": every address field blank. */
export const NEW_ADDRESS_VALUES: AddressFieldValues = {
  fullName: "",
  address: "",
  city: "",
  postalCode: "",
  country: "",
  phone: "",
};

/** The default address first; if none is flagged (a repairable corrupt state), the first listed. */
export function pickInitialAddress(addresses: readonly AddressView[]): AddressView | undefined {
  return addresses.find((address) => address.isDefault) ?? addresses[0];
}

/** Form values for a saved address. `null` columns become empty strings, exactly as a blank form field. */
export function addressViewValues(view: AddressView): AddressFieldValues {
  return {
    fullName: view.fullName,
    address: view.address,
    city: view.city,
    postalCode: view.postalCode,
    country: view.country,
    phone: view.phone ?? "",
  };
}

/** The saved pin, or `undefined`. Seeds the map picker; it travels WITH the address it belongs to and nowhere else. */
export function locationOfAddress(view: AddressView): ShippingLocation | undefined {
  return view.location ?? undefined;
}

/** The pre-fill shape `CheckoutForm` already accepts (the same one the legacy fallback uses). */
export function addressViewToShipping(view: AddressView): ShippingAddress {
  return {
    fullName: view.fullName,
    address: view.address,
    city: view.city,
    postalCode: view.postalCode,
    country: view.country,
    ...(view.phone ? { phone: view.phone } : {}),
    ...(view.location
      ? {
          latitude: view.location.latitude,
          longitude: view.location.longitude,
          ...(view.location.formattedAddress ? { formattedAddress: view.location.formattedAddress } : {}),
          ...(view.location.placeId ? { placeId: view.location.placeId } : {}),
        }
      : {}),
  };
}

/** True when the customer has changed any of the six fields away from the saved record (UI hint only). */
export function isEditedFromSaved(values: AddressFieldValues, saved: AddressView): boolean {
  const original = addressViewValues(saved);
  return CHECKOUT_ADDRESS_FIELDS.some((field) => values[field].trim() !== original[field].trim());
}

/**
 * Whether "Save this address" can add anything: it cannot when the form already holds an address that is in
 * the book (the same place and name). Advisory for the UI; the server applies the same rule and wins.
 */
export function canOfferSave(values: AddressFieldValues, addresses: readonly AddressView[]): boolean {
  return findDuplicateAddress(values, addresses) === undefined;
}
