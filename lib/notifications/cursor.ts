import { NOTIFICATION_MAX_PAGE_SIZE, NOTIFICATION_PAGE_SIZE } from "./constants";

/**
 * Keyset pagination cursor for the notification list: the (createdAt, id) of the last item of the previous page, encoded as
 * opaque base64url JSON. It carries no recipient or audience: those always come from the server session, so a cursor taken
 * from one user's response is simply a position and can never widen what another user can read.
 *
 * Decoding is strict. Anything that is not exactly `{ t: <ISO instant>, i: <uuid> }` is rejected, never "repaired".
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const MAX_CURSOR_LENGTH = 120;

export type NotificationCursor = { createdAt: Date; id: string };

export function encodeCursor(cursor: NotificationCursor): string {
  return Buffer.from(JSON.stringify({ t: cursor.createdAt.toISOString(), i: cursor.id }), "utf8").toString("base64url");
}

/** Returns null for any malformed cursor. */
export function decodeCursor(value: unknown): NotificationCursor | null {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_CURSOR_LENGTH || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const keys = Object.keys(parsed).sort().join(",");
    const { t, i } = parsed as Record<string, unknown>;
    if (keys !== "i,t" || typeof t !== "string" || typeof i !== "string" || !ISO_INSTANT.test(t) || !UUID.test(i)) return null;
    const createdAt = new Date(t);
    return Number.isNaN(createdAt.getTime()) || createdAt.toISOString() !== t ? null : { createdAt, id: i.toLowerCase() };
  } catch {
    return null;
  }
}

/** Page size from a query string: absent means the default; anything else must be a plain integer in range. */
export function parsePageLimit(value: string | null): number | null {
  if (value === null) return NOTIFICATION_PAGE_SIZE;
  if (!/^\d{1,3}$/.test(value)) return null;
  const limit = Number(value);
  return limit >= 1 && limit <= NOTIFICATION_MAX_PAGE_SIZE ? limit : null;
}
