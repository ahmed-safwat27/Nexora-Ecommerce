import { z } from "@/lib/zod";

import {
  SUPPORT_CATEGORIES, SUPPORT_MESSAGE_MAX_LENGTH, SUPPORT_SEARCH_MAX_LENGTH, SUPPORT_STATUSES, SUPPORT_SUBJECT_MAX_LENGTH,
  SUPPORT_SUBJECT_MIN_LENGTH, type SupportFieldError, type SupportStatus, SUPPORT_INBOX_VIEWS,
} from "./model";

/**
 * Input validation for support (Phase 8). Support text is untrusted. It is validated and NORMALIZED here, on the server, before
 * anything is stored or hashed:
 *  - Unicode NFC, so the same Arabic or Latin text always has the same stored form (and the same idempotency hash).
 *  - CRLF / CR become LF; the bidirectional OVERRIDE and EMBEDDING controls (U+202A-U+202E) and the isolate controls
 *    (U+2066-U+2069) are removed: they can make text read differently from how it is stored, and nothing legitimate needs them.
 *    The ordinary direction marks (LRM, RLM, ALM) that Arabic text uses are kept.
 *  - Other control characters (NUL, backspace, escape, ...) are REJECTED, not silently dropped. NUL would also be rejected by PostgreSQL.
 *  - Leading and trailing whitespace is trimmed; an empty or whitespace-only value is rejected.
 * Messages are stored as inert plain text and are never interpreted as HTML or Markdown: React escapes them on render and line
 * breaks are shown with CSS (`white-space: pre-wrap`), never by injecting markup.
 */

const BIDI_FORMATTING = /[\u202A-\u202E\u2066-\u2069]/g;
// C0 controls except TAB (\t) and LF (\n), DEL, and the C1 range.
const DISALLOWED_CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/;

export type TextCheck = { ok: true; value: string } | { ok: false; error: SupportFieldError };

function basicNormalize(raw: string): string {
  return raw.normalize("NFC").replace(/\r\n?/g, "\n").replace(BIDI_FORMATTING, "").trim();
}

export function normalizeMessageText(raw: unknown): TextCheck {
  if (typeof raw !== "string") return { ok: false, error: "MESSAGE_REQUIRED" };
  const value = basicNormalize(raw);
  if (value.length === 0) return { ok: false, error: "MESSAGE_REQUIRED" };
  if (DISALLOWED_CONTROL.test(value)) return { ok: false, error: "INVALID_CHARACTERS" };
  if (value.length > SUPPORT_MESSAGE_MAX_LENGTH) return { ok: false, error: "MESSAGE_TOO_LONG" };
  return { ok: true, value };
}

/** A subject is one line: any run of whitespace (including line breaks) becomes a single space. */
export function normalizeSubject(raw: unknown): TextCheck {
  if (typeof raw !== "string") return { ok: false, error: "SUBJECT_REQUIRED" };
  const stripped = raw.normalize("NFC").replace(BIDI_FORMATTING, "");
  if (DISALLOWED_CONTROL.test(stripped.replace(/[\t\n\r]/g, " "))) return { ok: false, error: "INVALID_CHARACTERS" };
  const value = stripped.replace(/\s+/g, " ").trim();
  if (value.length === 0) return { ok: false, error: "SUBJECT_REQUIRED" };
  if (value.length < SUPPORT_SUBJECT_MIN_LENGTH) return { ok: false, error: "SUBJECT_TOO_SHORT" };
  if (value.length > SUPPORT_SUBJECT_MAX_LENGTH) return { ok: false, error: "SUBJECT_TOO_LONG" };
  return { ok: true, value };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuidString = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const normalizeId = (value: unknown): string | null => (isUuidString(value) ? value.toLowerCase() : null);

export type ParseResult<T> = { ok: true; data: T } | { ok: false; fieldErrors: Partial<Record<string, SupportFieldError>> };

export type CreateConversationInput = {
  subject: string; category: (typeof SUPPORT_CATEGORIES)[number]; relatedOrderId: string | null; content: string; idempotencyKey: string;
};
export type ReplyInput = { conversationId: string; content: string; idempotencyKey: string };

/** The operation identity: a UUID chosen by the submitting form, bound server-side to the author and the content hash. */
function parseKey(value: unknown): string | null { return normalizeId(value); }

export function parseCreateConversationInput(raw: Record<string, unknown>): ParseResult<CreateConversationInput> {
  const fieldErrors: Partial<Record<string, SupportFieldError>> = {};
  const subject = normalizeSubject(raw.subject);
  if (!subject.ok) fieldErrors.subject = subject.error;
  const content = normalizeMessageText(raw.content);
  if (!content.ok) fieldErrors.content = content.error;
  const category = typeof raw.category === "string" && (SUPPORT_CATEGORIES as readonly string[]).includes(raw.category) ? (raw.category as CreateConversationInput["category"]) : null;
  if (!category) fieldErrors.category = "INVALID_CATEGORY";
  // "" / null / undefined mean "no related order"; anything else must be a UUID (ownership is resolved on the server later).
  let relatedOrderId: string | null = null;
  if (raw.relatedOrderId !== undefined && raw.relatedOrderId !== null && raw.relatedOrderId !== "") {
    relatedOrderId = normalizeId(raw.relatedOrderId);
    if (!relatedOrderId) fieldErrors.relatedOrderId = "INVALID_ORDER";
  }
  const idempotencyKey = parseKey(raw.idempotencyKey);
  if (!idempotencyKey) fieldErrors.idempotencyKey = "INVALID_KEY";
  if (Object.keys(fieldErrors).length > 0 || !subject.ok || !content.ok || !category || !idempotencyKey) return { ok: false, fieldErrors };
  return { ok: true, data: { subject: subject.value, category, relatedOrderId, content: content.value, idempotencyKey } };
}

export function parseReplyInput(raw: Record<string, unknown>): ParseResult<ReplyInput> {
  const fieldErrors: Partial<Record<string, SupportFieldError>> = {};
  const conversationId = normalizeId(raw.conversationId);
  if (!conversationId) fieldErrors.conversationId = "INVALID_ID";
  const content = normalizeMessageText(raw.content);
  if (!content.ok) fieldErrors.content = content.error;
  const idempotencyKey = parseKey(raw.idempotencyKey);
  if (!idempotencyKey) fieldErrors.idempotencyKey = "INVALID_KEY";
  if (Object.keys(fieldErrors).length > 0 || !conversationId || !content.ok || !idempotencyKey) return { ok: false, fieldErrors };
  return { ok: true, data: { conversationId, content: content.value, idempotencyKey } };
}

export function parseConversationId(value: unknown): string | null { return normalizeId(value); }

export function parseStatusInput(raw: Record<string, unknown>): ParseResult<{ conversationId: string; to: SupportStatus }> {
  const fieldErrors: Partial<Record<string, SupportFieldError>> = {};
  const conversationId = normalizeId(raw.conversationId);
  if (!conversationId) fieldErrors.conversationId = "INVALID_ID";
  const to = typeof raw.status === "string" && (SUPPORT_STATUSES as readonly string[]).includes(raw.status) ? (raw.status as SupportStatus) : null;
  if (!to) fieldErrors.status = "INVALID_STATUS";
  return conversationId && to ? { ok: true, data: { conversationId, to } } : { ok: false, fieldErrors };
}

/** Admin inbox query string. Unknown or malformed values fall back to the safe default; nothing here can widen access. */
export const adminInboxQuerySchema = z.object({
  view: z.enum(SUPPORT_INBOX_VIEWS).catch("all"),
  q: z.string().transform((v) => v.normalize("NFC").replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim().slice(0, SUPPORT_SEARCH_MAX_LENGTH)).catch(""),
  unread: z.enum(["1"]).optional().catch(undefined),
  cursor: z.string().max(200).optional().catch(undefined),
});
export type AdminInboxQuery = z.infer<typeof adminInboxQuerySchema>;

/** Escapes the LIKE wildcards of a user-supplied search term so "%" and "_" match literally. */
export const escapeLike = (term: string): string => term.replace(/[\\%_]/g, (c) => `\\${c}`);
