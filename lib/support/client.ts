import type { SupportErrorCode, SupportFieldError } from "./model";

/**
 * Browser-side helpers for the support forms. Pure and dependency-free so they can be unit-tested under node.
 *
 * The idempotency key is the identity of ONE send attempt. The form creates it, keeps it (with the draft) until the server confirms,
 * and re-sends the SAME key on a retry, so a lost response or a double click can never produce a second message. Editing the text
 * after a failed attempt starts a new attempt with a new key (the server rejects a reused key with different content).
 */
export function newIdempotencyKey(): string {
  const c = typeof globalThis !== "undefined" ? globalThis.crypto : undefined;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (c && typeof c.getRandomValues === "function") c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant 10
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export type SupportDraft = { text: string; key: string; subject?: string; category?: string; orderId?: string };

const draftKey = (scope: string) => `nexora:support-draft:${scope}`;

/** sessionStorage can be missing, full or blocked (private windows, previews): every access is guarded and the form works without it. */
export function readDraft(scope: string): SupportDraft | null {
  try {
    const raw = globalThis.sessionStorage?.getItem(draftKey(scope));
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<SupportDraft>;
    if (typeof value.text !== "string" || typeof value.key !== "string") return null;
    return {
      text: value.text.slice(0, 2000), key: value.key,
      subject: typeof value.subject === "string" ? value.subject.slice(0, 120) : undefined,
      category: typeof value.category === "string" ? value.category : undefined,
      orderId: typeof value.orderId === "string" ? value.orderId : undefined,
    };
  } catch {
    return null;
  }
}

export function writeDraft(scope: string, draft: SupportDraft): void {
  try {
    globalThis.sessionStorage?.setItem(draftKey(scope), JSON.stringify(draft));
  } catch { /* storage unavailable: the draft just lives in memory */ }
}

export function clearDraft(scope: string): void {
  try {
    globalThis.sessionStorage?.removeItem(draftKey(scope));
  } catch { /* ignore */ }
}

const ERROR_KEY: Record<SupportErrorCode, string> = {
  VALIDATION: "supportErrValidation",
  NOT_FOUND: "supportErrNotFound",
  FORBIDDEN: "supportErrForbidden",
  RATE_LIMITED: "supportErrRateLimited",
  CONVERSATION_CLOSED: "supportErrClosed",
  INVALID_TRANSITION: "supportErrTransition",
  IDEMPOTENCY_CONFLICT: "supportErrConflict",
  ORDER_NOT_FOUND: "supportErrOrder",
  UNAVAILABLE: "supportErrUnavailable",
};

const FIELD_KEY: Record<SupportFieldError, string> = {
  SUBJECT_REQUIRED: "supportFieldSubjectRequired",
  SUBJECT_TOO_SHORT: "supportFieldSubjectShort",
  SUBJECT_TOO_LONG: "supportFieldSubjectLong",
  MESSAGE_REQUIRED: "supportFieldMessageRequired",
  MESSAGE_TOO_LONG: "supportFieldMessageLong",
  INVALID_CHARACTERS: "supportFieldChars",
  INVALID_CATEGORY: "supportFieldCategory",
  INVALID_ORDER: "supportFieldOrder",
  INVALID_ID: "supportFieldGeneric",
  INVALID_KEY: "supportFieldGeneric",
  INVALID_STATUS: "supportFieldGeneric",
};

type Dictionary = Record<string, string>;

/** Stable error code -> localized sentence. An unknown code falls back to the generic "try again" text, never to raw server text. */
export const supportErrorText = (t: Dictionary, code: SupportErrorCode): string => t[ERROR_KEY[code] ?? "supportErrUnavailable"] ?? t.supportErrUnavailable;
export const supportFieldText = (t: Dictionary, error: SupportFieldError | undefined): string | null => (error ? t[FIELD_KEY[error] ?? "supportFieldGeneric"] ?? t.supportFieldGeneric : null);
