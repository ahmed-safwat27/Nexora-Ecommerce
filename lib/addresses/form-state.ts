import type { AddressView } from "@/lib/addresses/mapping";

/**
 * The address form's single state model (Phase 4D), same idea as `lib/checkout/form-state.ts`:
 * every editable value lives in one reducer, and server results never write into it, so a failed save
 * can never clear what the customer typed. Pure and dependency-free.
 */

export const ADDRESS_FORM_FIELDS = ["label", "fullName", "address", "city", "postalCode", "country", "phone"] as const;
export type AddressFormField = (typeof ADDRESS_FORM_FIELDS)[number];
export type AddressFormValues = Record<AddressFormField, string>;

/** Fields that are required to save (label and phone are optional). */
export const REQUIRED_ADDRESS_FIELDS: readonly AddressFormField[] = ["fullName", "address", "city", "postalCode", "country"];

export function initialAddressFormValues(address?: AddressView, defaults?: { fullName?: string }): AddressFormValues {
  return {
    label: address?.label ?? "",
    fullName: address?.fullName ?? defaults?.fullName ?? "",
    address: address?.address ?? "",
    city: address?.city ?? "",
    postalCode: address?.postalCode ?? "",
    country: address?.country ?? "",
    phone: address?.phone ?? "",
  };
}

export type AddressFormAction = { type: "edit"; field: AddressFormField; value: string };

export function addressFormReducer(state: AddressFormValues, action: AddressFormAction): AddressFormValues {
  return state[action.field] === action.value ? state : { ...state, [action.field]: action.value };
}

/** First field, in form order, that the server rejected: where focus should go. */
export function firstInvalidAddressField(fieldErrors: Record<string, string[]> | undefined): AddressFormField | undefined {
  if (!fieldErrors) return undefined;
  return ADDRESS_FORM_FIELDS.find((field) => (fieldErrors[field]?.length ?? 0) > 0);
}
