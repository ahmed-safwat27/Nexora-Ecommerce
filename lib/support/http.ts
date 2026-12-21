import type { MessageWindow } from "./queries";

/**
 * Query-string parsing for the support polling routes. Pure (no server-only import beyond a type), so it is unit-testable.
 * `afterSeq` (live updates) and `beforeSeq` (earlier history) are mutually exclusive non-negative integers; anything else is a 400,
 * never silently widened.
 */
const SEQ = /^\d{1,9}$/;

export type WindowParse = { ok: true; window: MessageWindow } | { ok: false };

export function parseMessageWindow(params: URLSearchParams): WindowParse {
  const after = params.get("afterSeq");
  const before = params.get("beforeSeq");
  if (after !== null && before !== null) return { ok: false };
  if (after !== null) return SEQ.test(after) ? { ok: true, window: { afterSeq: Number(after) } } : { ok: false };
  if (before !== null) return SEQ.test(before) && Number(before) >= 1 ? { ok: true, window: { beforeSeq: Number(before) } } : { ok: false };
  return { ok: true, window: {} };
}

/** Polling responses must never be cached by the browser or an intermediary: they are per-user and change constantly. */
export const NO_STORE = { "Cache-Control": "no-store" } as const;
