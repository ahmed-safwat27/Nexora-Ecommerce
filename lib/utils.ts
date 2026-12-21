import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

/** Merges Tailwind classes, resolving conflicts (last one wins). */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Converts a Prisma query result into a plain JS object by round-tripping
 * it through `JSON.stringify`/`JSON.parse`.
 *
 * This is what turns Prisma's `Decimal` fields into strings and `Date`
 * fields into ISO strings — the shape that `lib/validators.ts`'s
 * `productSchema` expects. It's also what makes the result safe to pass
 * from a Server Component to a Client Component, since only plain
 * serializable values can cross that boundary.
 */
export function convertToPlainObject<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

