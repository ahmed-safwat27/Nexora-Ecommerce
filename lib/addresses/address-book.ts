import "server-only";

import { Prisma } from "@/lib/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { findDuplicateAddress } from "@/lib/addresses/content";
import { decideLocation, locationFromShipping, NO_LOCATION, type LocationFields } from "@/lib/addresses/location";
import { toAddressView, toShippingAddress, type AddressView } from "@/lib/addresses/mapping";
import { addressViewToShipping, pickInitialAddress } from "@/lib/checkout/saved-addresses";
import {
  MAX_ADDRESSES_PER_USER,
  shippingAddressSchema,
  type AddressBookInput,
  type ShippingAddress,
} from "@/lib/validators";

/**
 * Customer address book data layer (Phase 4D).
 *
 * SECURITY MODEL
 * - Every function takes the owner's `userId` as its first argument, and callers get it ONLY from the
 *   authenticated server session (see `lib/actions/address.actions.ts`). Nothing here reads a user id
 *   from client input, and every query and write is scoped by it, so an id substituted by another
 *   customer matches no row (a generic NOT_FOUND, indistinguishable from a missing address).
 * - Errors are `AddressError` with a code the caller maps to a curated message. Database errors never
 *   leave this module as text, and address contents are never logged.
 *
 * CONCURRENCY
 * - Every mutation runs in one transaction that first locks the owner's "User" row
 *   (`SELECT ... FOR UPDATE`). That serializes all address changes for one customer, so two requests
 *   can never interleave "clear the default" / "set the default" or both pass the address-limit check.
 *   The partial unique index "Address_one_default_per_user" remains the database-level backstop.
 *
 * DEFAULT RULES
 * - The first address is the default. A user with addresses always has exactly one default
 *   (`healDefault` repairs a corrupt state at the end of every mutation).
 * - Deleting the default promotes the most recently updated remaining address (stable id tie-break).
 * - Deleting the LAST address also clears the legacy "User"."address" copy, otherwise the legacy
 *   fallback would resurrect an address the customer just deleted.
 */

export type AddressErrorCode = "NOT_FOUND" | "LIMIT_REACHED";

export class AddressError extends Error {
  readonly code: AddressErrorCode;
  constructor(code: AddressErrorCode) {
    super(code);
    this.name = "AddressError";
    this.code = code;
  }
}

type Tx = Prisma.TransactionClient;

/** Display / replacement order: default first, then most recently updated, then a stable id tie-break. */
const LIST_ORDER = [{ isDefault: "desc" as const }, { updatedAt: "desc" as const }, { id: "asc" as const }];
const REPLACEMENT_ORDER = [{ updatedAt: "desc" as const }, { id: "asc" as const }];

async function withUserLock<T>(userId: string, work: (tx: Tx) => Promise<T>): Promise<T> {
  return prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "User" WHERE "id" = ${userId}::uuid FOR UPDATE`;
    if (locked.length === 0) throw new AddressError("NOT_FOUND");
    return work(tx);
  });
}

async function healDefault(tx: Tx, userId: string): Promise<void> {
  if ((await tx.address.count({ where: { userId, isDefault: true } })) > 0) return;
  const next = await tx.address.findFirst({ where: { userId }, orderBy: REPLACEMENT_ORDER });
  if (next) await tx.address.update({ where: { id: next.id, userId }, data: { isDefault: true } });
}

function columns(input: AddressBookInput) {
  return {
    label: input.label ?? null,
    fullName: input.fullName,
    address: input.address,
    city: input.city,
    postalCode: input.postalCode,
    country: input.country,
    phone: input.phone ?? null,
  };
}

/** The owner's addresses, default first. Scoped to `userId`; another customer's rows can never appear. */
export async function listAddresses(userId: string): Promise<AddressView[]> {
  const rows = await prisma.address.findMany({ where: { userId }, orderBy: LIST_ORDER });
  return rows.map(toAddressView);
}

/**
 * One of the owner's addresses by id (Phase 4E: checkout re-validates a submitted saved-address id with this).
 * Scoped to `userId`: another customer's id, or an id that does not exist, both return `null`, so the caller
 * can only ever answer with one generic "not found".
 */
export async function getAddress(userId: string, addressId: string): Promise<AddressView | null> {
  const row = await prisma.address.findFirst({ where: { id: addressId, userId } });
  return row ? toAddressView(row) : null;
}

export type SaveIfNewResult = { status: "created" | "exists"; addressId: string };

/**
 * The explicit "save this checkout address" action (Phase 4E). NEVER updates an existing row.
 *
 * - The same address already in the book (same name, street, city, postal code and country, compared the
 *   way `lib/addresses/content.ts` defines): nothing is written and the existing id is returned
 *   (`exists`), so using a saved address, or saving the same one twice, can never create a duplicate.
 *   This check runs before the limit check, so an address that is already saved never reports "limit".
 * - Otherwise a new row is created, subject to the 10-address limit (`LIMIT_REACHED`).
 * - The new row is the default only when the customer had no address at all (the existing "first address is
 *   the default" rule). Using a different address for one order never changes the default.
 * - The map pin is stored only when a valid one was submitted with the address (`readLocationFields` rules).
 * Everything runs under the same per-customer lock as every other address mutation.
 */
export async function saveAddressIfNew(userId: string, input: AddressBookInput, fields: LocationFields): Promise<SaveIfNewResult> {
  return withUserLock(userId, async (tx) => {
    const rows = await tx.address.findMany({
      where: { userId },
      select: { id: true, fullName: true, address: true, city: true, postalCode: true, country: true },
    });
    const duplicate = findDuplicateAddress(input, rows);
    if (duplicate) return { status: "exists" as const, addressId: duplicate.id };
    if (rows.length >= MAX_ADDRESSES_PER_USER) throw new AddressError("LIMIT_REACHED");
    const location = fields.state === "valid" ? locationFromShipping(fields.location) : NO_LOCATION;
    const created = await tx.address.create({ data: { userId, ...columns(input), ...location, isDefault: rows.length === 0 } });
    return { status: "created" as const, addressId: created.id };
  });
}

export async function createAddress(
  userId: string,
  input: AddressBookInput,
  options: { fields: LocationFields; makeDefault: boolean },
): Promise<AddressView> {
  return withUserLock(userId, async (tx) => {
    const count = await tx.address.count({ where: { userId } });
    if (count >= MAX_ADDRESSES_PER_USER) throw new AddressError("LIMIT_REACHED");
    const location = options.fields.state === "valid" ? locationFromShipping(options.fields.location) : NO_LOCATION;
    const isDefault = count === 0 || options.makeDefault;
    if (isDefault) await tx.address.updateMany({ where: { userId, isDefault: true }, data: { isDefault: false } });
    const created = await tx.address.create({ data: { userId, ...columns(input), ...location, isDefault } });
    return toAddressView(created);
  });
}

export async function updateAddress(
  userId: string,
  addressId: string,
  input: AddressBookInput,
  fields: LocationFields,
): Promise<AddressView> {
  return withUserLock(userId, async (tx) => {
    const existing = await tx.address.findFirst({ where: { id: addressId, userId } });
    if (!existing) throw new AddressError("NOT_FOUND");
    const location = decideLocation({
      stored: existing,
      storedText: { address: existing.address, city: existing.city },
      nextText: { address: input.address, city: input.city },
      fields,
    });
    // `isDefault` is never changed here; only `setDefaultAddress` does that.
    const updated = await tx.address.update({ where: { id: addressId, userId }, data: { ...columns(input), ...location } });
    return toAddressView(updated);
  });
}

export async function deleteAddress(userId: string, addressId: string): Promise<void> {
  await withUserLock(userId, async (tx) => {
    const existing = await tx.address.findFirst({ where: { id: addressId, userId } });
    if (!existing) throw new AddressError("NOT_FOUND");
    await tx.address.delete({ where: { id: addressId, userId } });
    const remaining = await tx.address.count({ where: { userId } });
    if (remaining === 0) {
      await tx.user.update({ where: { id: userId }, data: { address: Prisma.DbNull } });
      return;
    }
    if (existing.isDefault) await healDefault(tx, userId);
  });
}

export async function setDefaultAddress(userId: string, addressId: string): Promise<void> {
  await withUserLock(userId, async (tx) => {
    const existing = await tx.address.findFirst({ where: { id: addressId, userId } });
    if (!existing) throw new AddressError("NOT_FOUND");
    if (existing.isDefault) return;
    await tx.address.updateMany({ where: { userId, isDefault: true }, data: { isDefault: false } });
    await tx.address.update({ where: { id: addressId, userId }, data: { isDefault: true } });
  });
}

/**
 * Profile save: the name stays on the user, the address goes to the DEFAULT address row (updated in
 * place, so repeated saves never create duplicates). With no address yet, the first one is created.
 * The map pin follows the same preserve-or-invalidate rules as any edit.
 */
export async function saveProfileAddress(
  userId: string,
  name: string,
  input: AddressBookInput,
  fields: LocationFields,
): Promise<void> {
  await withUserLock(userId, async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { name } });
    const target =
      (await tx.address.findFirst({ where: { userId, isDefault: true } })) ??
      (await tx.address.findFirst({ where: { userId }, orderBy: REPLACEMENT_ORDER }));

    if (!target) {
      const location = fields.state === "valid" ? locationFromShipping(fields.location) : NO_LOCATION;
      await tx.address.create({ data: { userId, ...columns(input), ...location, isDefault: true } });
      return;
    }

    const location = decideLocation({
      stored: target,
      storedText: { address: target.address, city: target.city },
      nextText: { address: input.address, city: input.city },
      fields,
    });
    // The profile form has no label field, so the label is left exactly as it is.
    const { label: _label, ...profileColumns } = columns(input);
    void _label;
    await tx.address.update({ where: { id: target.id, userId }, data: { ...profileColumns, ...location } });
    await healDefault(tx, userId);
  });
}

/**
 * The address checkout and the profile pre-fill from.
 *
 * - If the customer has any Address rows: the default one (or, if none is flagged, the most recently
 *   updated), validated with the shared schema. An invalid row yields `undefined`; the legacy copy is
 *   NOT consulted, because a customer with an address book must never be shown stale legacy data.
 * - Only a customer with NO Address rows falls back to the legacy "User"."address" JSON, and only if
 *   it is valid. Reading never writes anything.
 */
export async function getSavedAddress(userId: string): Promise<ShippingAddress | undefined> {
  const row = await prisma.address.findFirst({ where: { userId }, orderBy: LIST_ORDER });
  if (row) {
    const parsed = shippingAddressSchema.safeParse(toShippingAddress(row));
    return parsed.success ? parsed.data : undefined;
  }
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { address: true } });
  const legacy = shippingAddressSchema.safeParse(user?.address);
  return legacy.success ? legacy.data : undefined;
}

/**
 * What the checkout page starts from (Phase 4E), in one server-side read.
 *
 * - `addresses`: the customer's OWN saved addresses, default first (never another customer's).
 * - `initialSelectedAddressId` / `prefill`: the default address, or if none is flagged the first listed.
 * - Only a customer with NO saved addresses gets the legacy `User.address` pre-fill (`getSavedAddress`, valid
 *   legacy only). A customer who has any saved address never falls back to stale legacy data, even when the
 *   default row would not pre-fill.
 */
export async function getCheckoutAddressState(userId: string): Promise<{
  addresses: AddressView[];
  initialSelectedAddressId: string | null;
  prefill: ShippingAddress | undefined;
}> {
  const addresses = await listAddresses(userId);
  const initial = pickInitialAddress(addresses);
  const prefill = initial ? addressViewToShipping(initial) : await getSavedAddress(userId);
  return { addresses, initialSelectedAddressId: initial?.id ?? null, prefill };
}
