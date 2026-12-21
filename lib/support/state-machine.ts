import type { SupportSenderRole, SupportStatus } from "./model";

/**
 * The conversation lifecycle (Phase 8). Pure and exhaustive; the SERVER enforces it inside the domain service on a row-locked
 * conversation, so the UI is never the only thing that blocks an invalid transition.
 *
 *   OPEN                  support must act next
 *   WAITING_FOR_CUSTOMER  support replied; the customer must act next
 *   RESOLVED              support considers it solved. A CUSTOMER reply reopens it (to OPEN). Nothing else changes it but an administrator.
 *   CLOSED                finished. A customer can NEVER reopen it (they start a new conversation). Only an administrator, explicitly.
 *
 * Why no IN_PROGRESS: there is a shared inbox and no assignment, so "support is looking at it" carries no information that
 * OPEN does not (OPEN already means "support must act"). A status nobody can act on differently is redundant.
 *
 * Messages (the status follows the message, never the other way round):
 *   customer message: OPEN -> OPEN, WAITING_FOR_CUSTOMER -> OPEN, RESOLVED -> OPEN (the reopen rule), CLOSED -> rejected
 *   admin reply:      OPEN -> WAITING_FOR_CUSTOMER, WAITING_FOR_CUSTOMER -> WAITING_FOR_CUSTOMER, RESOLVED / CLOSED -> rejected
 *                     (an administrator reopens first, explicitly, and that is audited)
 *
 * Explicit administrator status changes:
 *   OPEN / WAITING_FOR_CUSTOMER -> RESOLVED | CLOSED
 *   RESOLVED -> OPEN (reopen) | CLOSED
 *   CLOSED -> OPEN (reopen)
 * Choosing the current status is a no-op, not an error (it makes a double click or a retry harmless).
 */

export function nextStatusOnMessage(role: SupportSenderRole, current: SupportStatus): SupportStatus | null {
  if (role === "CUSTOMER") {
    switch (current) {
      case "OPEN": case "WAITING_FOR_CUSTOMER": case "RESOLVED": return "OPEN";
      case "CLOSED": return null;
    }
  }
  switch (current) {
    case "OPEN": case "WAITING_FOR_CUSTOMER": return "WAITING_FOR_CUSTOMER";
    case "RESOLVED": case "CLOSED": return null;
  }
}

export const ADMIN_STATUS_TRANSITIONS: Readonly<Record<SupportStatus, readonly SupportStatus[]>> = {
  OPEN: ["RESOLVED", "CLOSED"],
  WAITING_FOR_CUSTOMER: ["RESOLVED", "CLOSED"],
  RESOLVED: ["OPEN", "CLOSED"],
  CLOSED: ["OPEN"],
};

export const canAdminChangeStatus = (from: SupportStatus, to: SupportStatus): boolean => ADMIN_STATUS_TRANSITIONS[from].includes(to);

/** True when a customer can add a message (it may reopen a RESOLVED conversation). */
export const customerCanReply = (status: SupportStatus): boolean => nextStatusOnMessage("CUSTOMER", status) !== null;
/** True when an administrator can reply without reopening first. */
export const adminCanReply = (status: SupportStatus): boolean => nextStatusOnMessage("ADMIN", status) !== null;

export type SupportAwaiting = "SUPPORT" | "CUSTOMER" | "NONE";
export function awaiting(status: SupportStatus): SupportAwaiting {
  return status === "OPEN" ? "SUPPORT" : status === "WAITING_FOR_CUSTOMER" ? "CUSTOMER" : "NONE";
}

/**
 * Customer-visible status changes made by an ADMINISTRATOR that notify the customer: resolved, closed and reopened.
 * A reply already notifies (and moves OPEN -> WAITING_FOR_CUSTOMER), so that move is never announced a second time.
 */
export type NotifiedSupportStatus = "OPEN" | "RESOLVED" | "CLOSED";
export const isNotifiedStatusTarget = (to: SupportStatus): to is NotifiedSupportStatus => to === "OPEN" || to === "RESOLVED" || to === "CLOSED";
