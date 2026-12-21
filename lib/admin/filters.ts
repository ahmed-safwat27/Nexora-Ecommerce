/**
 * Bounded, validated list filters for admin pages (Phase 6).
 *
 * Every value that reaches a Prisma `where` from a query string goes through one of these, so a malformed or hostile value
 * is dropped (or clamped) instead of being cast with `as never` and left to throw inside Prisma. Nothing here touches the
 * database and nothing authorizes anything: authorization is `requireAdminPage()` / `getAdminActorId()`.
 */
export const ADMIN_PAGE_SIZE = 25;
export const ADMIN_MAX_PAGE = 10_000;
export const ADMIN_SEARCH_MAX_LENGTH = 100;

export type SearchParams = Record<string, string | string[] | undefined>;

/** The first value of a query parameter, as a string (an array or a missing value becomes ""). */
export function firstParam(params: SearchParams, key: string): string {
  const value = params[key];
  return typeof value === "string" ? value : "";
}

/** A positive integer page number, defaulting to 1 and bounded so a huge offset can never be requested. */
export function parsePageParam(value: unknown): number {
  const number = typeof value === "string" && /^\d{1,6}$/.test(value) ? Number(value) : 1;
  return Math.min(ADMIN_MAX_PAGE, Math.max(1, number));
}

/** Trimmed free-text search, control characters removed, bounded in length. */
export function parseSearchParam(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001F\u007F]/g, " ").trim().slice(0, ADMIN_SEARCH_MAX_LENGTH);
}

/** A value from a closed list, or undefined. Never a cast. */
export function parseEnumParam<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : undefined;
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MIN_YEAR = 2000;
const MAX_YEAR = 2100;

/** A strict calendar date `YYYY-MM-DD` interpreted as a UTC day. Impossible dates (2026-02-31) and out-of-range years are rejected. */
export function parseDateParam(value: unknown): Date | undefined {
  if (typeof value !== "string") return undefined;
  const match = DATE_ONLY.exec(value);
  if (!match) return undefined;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (year < MIN_YEAR || year > MAX_YEAR) return undefined;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date : undefined;
}

/**
 * An inclusive day range as a half-open interval `[from, toExclusive)` in UTC. A reversed range (from after to) is
 * discarded as a whole rather than silently swapped, so the page never shows a result for a filter the user did not write.
 */
export function parseDateRange(fromValue: unknown, toValue: unknown): { from?: Date; toExclusive?: Date } {
  const from = parseDateParam(fromValue);
  const to = parseDateParam(toValue);
  if (from && to && from.getTime() > to.getTime()) return {};
  return { from, toExclusive: to ? new Date(to.getTime() + 24 * 60 * 60 * 1000) : undefined };
}

export function pageCount(total: number, pageSize = ADMIN_PAGE_SIZE): number {
  return Math.max(1, Math.ceil(total / pageSize));
}

/** Clamp the requested page to the last real page so an out-of-range `?page=N` never becomes a wasted OFFSET. */
export function clampPage(requested: number, total: number, pageSize = ADMIN_PAGE_SIZE): number {
  return Math.min(requested, pageCount(total, pageSize));
}

/** Builds `?a=1&b=2`, omitting empty values. */
export function buildQuery(values: Record<string, string | number | undefined>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value !== undefined && value !== "") query.set(key, String(value));
  const text = query.toString();
  return text ? `?${text}` : "";
}
