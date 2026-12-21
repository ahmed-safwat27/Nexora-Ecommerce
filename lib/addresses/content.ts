/**
 * Address identity and duplicate detection (Phase 4E). Pure: no database, no framework.
 *
 * Two addresses are "the same address" when the fields that say WHERE and FOR WHOM agree after harmless
 * differences are removed (Unicode form, case, repeated spaces). The phone number and the map pin are
 * deliberately not part of the identity: the same place with a different phone or a nudged pin is not a
 * second address, and the checkout "save" never rewrites an existing row (changing a saved address's phone
 * or pin is an Address Book edit).
 *
 * The server uses this to refuse a duplicate; the checkout form uses the very same function only to decide
 * whether offering "save" makes sense. The server is authoritative either way.
 */

export type AddressIdentity = {
  fullName: string;
  address: string;
  city: string;
  postalCode: string;
  country: string;
};

const clean = (value: string) => value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

/** JSON-encoded so no field value can ever collide with a separator. */
export function addressIdentityKey(address: AddressIdentity): string {
  return JSON.stringify([address.fullName, address.address, address.city, address.postalCode, address.country].map(clean));
}

export function sameAddressIdentity(a: AddressIdentity, b: AddressIdentity): boolean {
  return addressIdentityKey(a) === addressIdentityKey(b);
}

/** The first existing address that is the same address as `candidate`, if any. */
export function findDuplicateAddress<T extends AddressIdentity>(candidate: AddressIdentity, existing: readonly T[]): T | undefined {
  const key = addressIdentityKey(candidate);
  return existing.find((entry) => addressIdentityKey(entry) === key);
}

/**
 * The fields an order's address snapshot holds that an address-book row can also hold (Phase 4F). Delivery
 * notes are deliberately absent: they belong to the order only and are never saved.
 */
export type CommittedAddressFields = AddressIdentity & {
  phone?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  formattedAddress?: string | null;
  placeId?: string | null;
};

/**
 * Whether `submitted` IS the address committed to an order, field for field (Phase 4F).
 *
 * Unlike `sameAddressIdentity` (a forgiving "is this the same place" rule used to refuse duplicates) this is
 * strict on purpose: it decides whether a checkout request may save an address "for this order". Both sides are
 * expected to be already validated and normalized by `shippingAddressSchema`, so equality is exact. Phone and
 * pin count, because the saved row will be built from the committed snapshot and the customer must be
 * asking for exactly that. Delivery notes do not count: they are never part of a saved address.
 */
export function sameCommittedAddress(submitted: CommittedAddressFields, committed: CommittedAddressFields): boolean {
  const text = (value: string | null | undefined) => value ?? "";
  const number = (value: number | null | undefined) => value ?? null;
  return (
    submitted.fullName === committed.fullName &&
    submitted.address === committed.address &&
    submitted.city === committed.city &&
    submitted.postalCode === committed.postalCode &&
    submitted.country === committed.country &&
    text(submitted.phone) === text(committed.phone) &&
    number(submitted.latitude) === number(committed.latitude) &&
    number(submitted.longitude) === number(committed.longitude) &&
    text(submitted.formattedAddress) === text(committed.formattedAddress) &&
    text(submitted.placeId) === text(committed.placeId)
  );
}
