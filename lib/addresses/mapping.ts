import type { ShippingAddress, ShippingLocation } from "@/lib/validators";

/**
 * Shapes of a saved address (Phase 4D). Pure: no database, no framework.
 *
 * `AddressRow` is the subset of the Prisma `Address` row these helpers read, so tests can build rows
 * without a database. `AddressView` is what crosses to the browser: no `userId`, no dates, and the
 * pin only as `location` (used to seed the map picker when editing). Coordinates are never rendered
 * as address text; the UI only says that a pin is saved.
 */

export type AddressRow = {
  id: string;
  label: string | null;
  fullName: string;
  address: string;
  city: string;
  postalCode: string;
  country: string;
  phone: string | null;
  latitude: number | null;
  longitude: number | null;
  formattedAddress: string | null;
  placeId: string | null;
  isDefault: boolean;
};

export type AddressView = {
  id: string;
  label: string | null;
  fullName: string;
  address: string;
  city: string;
  postalCode: string;
  country: string;
  phone: string | null;
  isDefault: boolean;
  location: ShippingLocation | null;
};

function locationOf(row: AddressRow): ShippingLocation | null {
  if (row.latitude === null || row.longitude === null) return null;
  return {
    latitude: row.latitude,
    longitude: row.longitude,
    ...(row.formattedAddress ? { formattedAddress: row.formattedAddress } : {}),
    ...(row.placeId ? { placeId: row.placeId } : {}),
  };
}

export function toAddressView(row: AddressRow): AddressView {
  return {
    id: row.id,
    label: row.label,
    fullName: row.fullName,
    address: row.address,
    city: row.city,
    postalCode: row.postalCode,
    country: row.country,
    phone: row.phone,
    isDefault: row.isDefault,
    location: locationOf(row),
  };
}

/** The checkout/profile form shape. `null` columns become absent fields, never empty strings. */
export function toShippingAddress(row: AddressRow): ShippingAddress {
  const location = locationOf(row);
  return {
    fullName: row.fullName,
    address: row.address,
    city: row.city,
    postalCode: row.postalCode,
    country: row.country,
    ...(row.phone ? { phone: row.phone } : {}),
    ...(location
      ? {
          latitude: location.latitude,
          longitude: location.longitude,
          ...(location.formattedAddress ? { formattedAddress: location.formattedAddress } : {}),
          ...(location.placeId ? { placeId: location.placeId } : {}),
        }
      : {}),
  };
}
