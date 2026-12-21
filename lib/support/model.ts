/**
 * Customer support model (Phase 8). Client-safe: no database, no server-only imports.
 *
 * Human support only. Nothing in lib/support/** imports from lib/ai/** and nothing here is reachable from a model: Nexora
 * Intelligence (Track B) has no access to support conversations (see docs/customer-support.md, "AI boundary").
 */

/** Mirrors the `SupportConversationStatus` database enum. */
export const SUPPORT_STATUSES = ["OPEN", "WAITING_FOR_CUSTOMER", "RESOLVED", "CLOSED"] as const;
export type SupportStatus = (typeof SUPPORT_STATUSES)[number];

/** Mirrors the `SupportCategory` database enum. Every category has an operational meaning: it is what an administrator filters and triages by. */
export const SUPPORT_CATEGORIES = ["ORDER", "PAYMENT", "PRODUCT", "DELIVERY", "ACCOUNT", "OTHER"] as const;
export type SupportCategory = (typeof SUPPORT_CATEGORIES)[number];

/** Mirrors the `SupportSenderRole` database enum. There are no SYSTEM messages: no real system event needs one. */
export const SUPPORT_SENDER_ROLES = ["CUSTOMER", "ADMIN"] as const;
export type SupportSenderRole = (typeof SUPPORT_SENDER_ROLES)[number];

export const SUPPORT_SUBJECT_MIN_LENGTH = 3;
export const SUPPORT_SUBJECT_MAX_LENGTH = 120;
/** Same limit as the baseline (`SupportMessage.content` is VARCHAR(2000)). */
export const SUPPORT_MESSAGE_MAX_LENGTH = 2000;

/** Conversations per page (customer list and admin inbox). */
export const SUPPORT_CONVERSATION_PAGE_SIZE = 20;
export const SUPPORT_CONVERSATION_MAX_PAGE_SIZE = 50;
/** Messages per timeline page (initial load and each "earlier messages" page). */
export const SUPPORT_MESSAGE_PAGE_SIZE = 30;
export const SUPPORT_MESSAGE_MAX_PAGE_SIZE = 50;
/** Orders offered in the "related order" selector (the customer's most recent ones). */
export const SUPPORT_ORDER_OPTION_LIMIT = 50;
/** Longest admin search term. */
export const SUPPORT_SEARCH_MAX_LENGTH = 100;
/** Badge counts are computed over at most this many rows and shown as "99+". */
export const SUPPORT_UNREAD_COUNT_CAP = 100;

/** Polling: only while the tab is visible, and only while a conversation is open (never on a list). Documented limitation: no push channel. */
export const SUPPORT_THREAD_POLL_INTERVAL_MS = 15_000;
export const SUPPORT_BADGE_POLL_INTERVAL_MS = 60_000;

/** Admin inbox views. `all` shows everything; the others are status filters. */
export const SUPPORT_INBOX_VIEWS = ["all", "awaiting_support", "awaiting_customer", "resolved", "closed"] as const;
export type SupportInboxView = (typeof SUPPORT_INBOX_VIEWS)[number];
export const SUPPORT_VIEW_STATUS: Record<Exclude<SupportInboxView, "all">, SupportStatus> = {
  awaiting_support: "OPEN",
  awaiting_customer: "WAITING_FOR_CUSTOMER",
  resolved: "RESOLVED",
  closed: "CLOSED",
};

/**
 * Stable, UI-mappable error codes. The server never returns exception text; the client maps a code to a localized message.
 *  - retryable: the same submission (same operation identity) can safely be sent again.
 */
export type SupportErrorCode =
  | "VALIDATION"            // the input is not acceptable (field errors say which)
  | "NOT_FOUND"             // no such conversation FOR THIS ACTOR (also returned for another customer's conversation)
  | "FORBIDDEN"             // not signed in / not an administrator
  | "RATE_LIMITED"          // too many requests; retry later
  | "CONVERSATION_CLOSED"   // the conversation no longer accepts this message
  | "INVALID_TRANSITION"    // the status change is not allowed from the current status
  | "IDEMPOTENCY_CONFLICT"  // the operation identity was already used for different content
  | "ORDER_NOT_FOUND"       // the chosen order is not one of the customer's orders
  | "UNAVAILABLE";          // something failed on our side; nothing was stored; retry is safe

export type SupportFieldError =
  | "SUBJECT_REQUIRED" | "SUBJECT_TOO_SHORT" | "SUBJECT_TOO_LONG"
  | "MESSAGE_REQUIRED" | "MESSAGE_TOO_LONG"
  | "INVALID_CHARACTERS" | "INVALID_CATEGORY" | "INVALID_ORDER" | "INVALID_ID" | "INVALID_KEY" | "INVALID_STATUS";

export type SupportResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: SupportErrorCode; retryable: boolean; fieldErrors?: Partial<Record<string, SupportFieldError>> };

export const supportOk = <T,>(data: T): SupportResult<T> => ({ ok: true, data });
export const supportFail = (code: SupportErrorCode, extra: { fieldErrors?: Partial<Record<string, SupportFieldError>> } = {}): SupportResult<never> => ({
  ok: false, code, retryable: code === "UNAVAILABLE" || code === "RATE_LIMITED", ...extra,
});

export const isSupportStatus = (value: unknown): value is SupportStatus => typeof value === "string" && (SUPPORT_STATUSES as readonly string[]).includes(value);
export const isSupportCategory = (value: unknown): value is SupportCategory => typeof value === "string" && (SUPPORT_CATEGORIES as readonly string[]).includes(value);
