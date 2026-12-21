import { decodeCursor as decode, encodeCursor as encode } from "@/lib/notifications/cursor";

/**
 * Keyset cursor for conversation lists: (lastMessageAt, id) of the last row of the previous page, as opaque base64url JSON.
 * The same strict, tested codec as the notification list (a cursor is only a position; it carries no owner or filter, so a
 * cursor from one user can never widen what another user can read). Anything malformed decodes to null.
 */
export type ConversationCursor = { lastMessageAt: Date; id: string };

export const encodeConversationCursor = (cursor: ConversationCursor): string => encode({ createdAt: cursor.lastMessageAt, id: cursor.id });

export function decodeConversationCursor(value: unknown): ConversationCursor | null {
  const decoded = decode(value);
  return decoded ? { lastMessageAt: decoded.createdAt, id: decoded.id } : null;
}
