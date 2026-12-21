/**
 * Helpers that keep the written address and the confirmed map pin honest with
 * each other (Phase 4B).
 *
 * A confirmed pin is only valid for the address text it was confirmed against.
 * If the customer edits the street or city afterwards, the pin may now point
 * somewhere else, so it is withheld from the order until they confirm it again.
 */

export type AddressText = { address: string; city: string };

/** Case, spacing and Unicode-form insensitive, so harmless edits don't invalidate a pin. */
export function normalizeAddressText({ address, city }: AddressText): string {
  const clean = (value: string) => value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
  return `${clean(address)}|${clean(city)}`;
}

/** True when the customer changed street or city after the pin was confirmed. */
export function isPinStale(confirmedSnapshot: string, current: AddressText): boolean {
  return confirmedSnapshot !== normalizeAddressText(current);
}
