import "server-only";

import { randomUUID } from "node:crypto";
import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";
import { reportServerError } from "@/lib/observability";
import { encodeCartNotices, isValidSessionCartId, mergeCartItems, parseStoredCartItems } from "@/lib/cart-utils";
import { recalculateCart, type CartTotals } from "@/lib/cart-core";
import { CART_NOTICE_COOKIE, SESSION_CART_ID_COOKIE } from "@/lib/constants/cart";

/**
 * Guest cart -> account cart merge.
 *
 * SECURITY: this module is intentionally NOT a "use server" file, so none of
 * its exports is a remotely callable Server Action. `userId` must only ever be
 * supplied by server code that obtained it from a trusted source: the Auth.js
 * session, the row just created at sign-up, or the account whose password was
 * verified in the same request. Never from request input.
 *
 * Guarantees:
 *  - The guest cart is only consumed in the same database write that gives its
 *    contents to the account. If anything fails, nothing changes and the guest
 *    cookie is kept so the merge can be retried.
 *  - Re-running a merge cannot double quantities: the guest cart is gone after
 *    a successful merge, and every write is guarded by the cart `version`.
 *  - Stock, price and coupon rules are re-applied from the database.
 */

export type MergeStatus =
  /** Nothing to merge (no guest cart, stale identifier, or an empty guest cart). */
  | "none"
  /** Account had no cart: the guest cart row became the account cart. */
  | "transferred"
  /** Both carts existed: items were combined into the account cart. */
  | "merged"
  /** The merge could not complete; both carts are untouched. */
  | "failed";

export type MergeResult = {
  status: MergeStatus;
  /** Customer-facing explanations of any quantity/price/coupon adjustments. */
  messages: string[];
  /** True when the guest identifier no longer addresses a live guest cart. */
  clearCookie: boolean;
};

class MergeConflictError extends Error {}

const MAX_ATTEMPTS = 2; // one initial attempt + one re-read after a lost race

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Error && "code" in error && (error as { code?: string }).code === "P2002";
}

function cartData(next: CartTotals) {
  return {
    items: next.items as unknown as object[],
    itemsPrice: next.itemsPrice,
    shippingPrice: next.shippingPrice,
    taxPrice: next.taxPrice,
    totalPrice: next.totalPrice,
    discountPrice: next.discountPrice,
    currency: next.currency,
    couponCode: next.couponCode,
  };
}

async function recalculated(items: ReturnType<typeof parseStoredCartItems>, couponCode: string | null) {
  const result = await recalculateCart(items, couponCode);
  const next: CartTotals = {
    items: result.validItems,
    itemsPrice: result.itemsPrice,
    shippingPrice: result.shippingPrice,
    taxPrice: result.taxPrice,
    totalPrice: result.totalPrice,
    discountPrice: result.discountPrice,
    currency: result.currency,
    couponCode: result.couponCode,
  };
  const messages = [...result.errors, ...(result.couponError ? [result.couponError] : [])];
  return { next, messages };
}

/**
 * Merge the guest cart identified by `guestSessionCartId` into `userId`'s cart.
 * Cookie-free and never throws; failures are reported as `status: "failed"`.
 */
export async function mergeGuestCartIntoAccount(userId: string, guestSessionCartId: string): Promise<MergeResult> {
  if (!isValidSessionCartId(guestSessionCartId)) return { status: "none", messages: [], clearCookie: true };

  try {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      // Only a *guest* cart (userId IS NULL) can be addressed by a guest identifier.
      const guest = await prisma.cart.findFirst({ where: { sessionCartId: guestSessionCartId, userId: null } });
      if (!guest) return { status: "none", messages: [], clearCookie: true };

      const guestItems = parseStoredCartItems(guest.items);
      if (guestItems.length === 0) {
        // Nothing to give the account. Retire the empty guest cart (best effort,
        // version-guarded) and never touch the account cart.
        await prisma.cart.deleteMany({ where: { id: guest.id, version: guest.version, userId: null } });
        return { status: "none", messages: [], clearCookie: true };
      }

      const account = await prisma.cart.findUnique({ where: { userId } });

      if (!account) {
        // Ownership transfer: re-key the guest row to the account in ONE guarded
        // UPDATE (also re-applying authoritative stock/price/coupon data). The
        // unique(userId) constraint arbitrates a concurrent account-cart creation.
        const { next, messages } = await recalculated(guestItems, guest.couponCode);
        try {
          const moved = await prisma.cart.updateMany({
            where: { id: guest.id, version: guest.version, userId: null },
            data: {
              ...cartData(next),
              userId,
              // The guest identifier must stop addressing this cart.
              sessionCartId: `user_${randomUUID()}`,
              version: { increment: 1 },
            },
          });
          if (moved.count === 1) return { status: "transferred", messages, clearCookie: true };
        } catch (error) {
          if (!isUniqueViolation(error)) throw error;
          // The account got a cart in the meantime: fall through to a re-read and merge.
        }
        continue;
      }

      // Both carts exist: combine, re-apply authoritative rules, then update the
      // account cart and consume the guest cart in one transaction.
      const combined = mergeCartItems(parseStoredCartItems(account.items), guestItems);
      // The account's coupon wins; a guest-only coupon is adopted (and re-validated).
      const { next, messages } = await recalculated(combined, account.couponCode ?? guest.couponCode);
      try {
        await prisma.$transaction(async (tx) => {
          const updated = await tx.cart.updateMany({
            where: { id: account.id, version: account.version },
            data: { ...cartData(next), version: { increment: 1 } },
          });
          const consumed = await tx.cart.deleteMany({ where: { id: guest.id, version: guest.version, userId: null } });
          // Throwing rolls back BOTH writes.
          if (updated.count !== 1 || consumed.count !== 1) throw new MergeConflictError();
        });
        return { status: "merged", messages, clearCookie: true };
      } catch (error) {
        if (!(error instanceof MergeConflictError)) throw error;
        // A cart changed under us: re-read once and try again on fresh state.
      }
    }
    throw new MergeConflictError("Cart changed repeatedly during merge");
  } catch (error) {
    reportServerError("commerce.cart_merge_failed", { userId }, error);
    // Both carts are untouched and the caller keeps the guest cookie, so the
    // merge is retried on the customer's next cart request.
    return { status: "failed", messages: [], clearCookie: false };
  }
}

/**
 * Merge the guest cart referenced by the request's guest cookie into `userId`'s
 * account cart, then retire the cookie. Never throws, so a cart problem can
 * never turn a successful sign-in into a failed one.
 */
export async function mergeGuestCartFromCookie(userId: string): Promise<MergeResult> {
  try {
    const cookieStore = await cookies();
    const guestSessionCartId = cookieStore.get(SESSION_CART_ID_COOKIE)?.value;
    if (guestSessionCartId === undefined) return { status: "none", messages: [], clearCookie: false };

    const result = await mergeGuestCartIntoAccount(userId, guestSessionCartId);

    if (result.clearCookie) cookieStore.delete(SESSION_CART_ID_COOKIE);
    const notice = encodeCartNotices(result.messages);
    if (notice) {
      cookieStore.set(CART_NOTICE_COOKIE, notice, {
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        maxAge: 60 * 60, // read by the next cart view; expires if never opened
        path: "/",
      });
    }
    return result;
  } catch (error) {
    reportServerError("commerce.cart_merge_failed", { userId }, error);
    return { status: "failed", messages: [], clearCookie: false };
  }
}

/**
 * Issue a brand-new guest cart identifier, overwriting any existing cookie value.
 * The single place that defines the guest cookie's attributes.
 */
export async function issueGuestCartCookie(): Promise<string> {
  const cookieStore = await cookies();
  const sessionCartId = `guest_${randomUUID()}`;
  cookieStore.set(SESSION_CART_ID_COOKIE, sessionCartId, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 60 * 60 * 24 * 30, // 30 days
    path: "/",
  });
  return sessionCartId;
}

/**
 * The guest identifier currently in the browser: `null` when there is none or when its shape is not one
 * this server issues (such a value can address no cart). THROWS if the cookie store cannot be read:
 * "could not look" must never be mistaken for "there is nothing to retire".
 */
export async function readGuestSessionCartId(): Promise<string | null> {
  const value = (await cookies()).get(SESSION_CART_ID_COOKIE)?.value;
  return isValidSessionCartId(value) ? value : null;
}

export type GuestRetirementStatus =
  /** An abandoned guest cart was re-keyed, so the old identifier now addresses nothing. */
  | "retired"
  /** There was nothing to retire (no/invalid id, or no guest cart behind it: merged, consumed, empty, never saved). Not an error. */
  | "none";

/**
 * Make the old guest identifier unusable by re-keying the abandoned guest row (if any) to a random
 * `retired_<uuid>` key.
 *
 * The retired key is not a valid guest identifier (it can never pass `isValidSessionCartId`), is never
 * issued to a browser and is unrelated to any fresh identifier. The row is NOT attached to anyone, keeps
 * its items and `version` (so the `Cart.version` guards are unaffected), and only a row with
 * `userId IS NULL` can be retired: account-owned rows are never touched, whatever their key looks like.
 *
 * A successful database operation that matches no row is `"none"`, not an error.
 * THROWS if the database operation fails: callers must treat that as "retirement NOT guaranteed".
 */
export async function retireAbandonedGuestCart(guestSessionCartId?: string | null): Promise<GuestRetirementStatus> {
  if (!isValidSessionCartId(guestSessionCartId)) return "none";
  const result = await prisma.cart.updateMany({
    where: { sessionCartId: guestSessionCartId, userId: null },
    data: { sessionCartId: `retired_${randomUUID()}` },
  });
  return result.count > 0 ? "retired" : "none";
}

/**
 * Give the browser a fresh anonymous guest identifier (independent of any previous one) and drop the
 * leaving user's unread merge notices. Hygiene only: the security guarantee is `retireAbandonedGuestCart`,
 * so a failure here cannot expose anything. Never throws. If a fresh identifier cannot be issued the old
 * cookie is deleted instead; `getSessionCartId` then issues a new one on the next cart request.
 */
export async function rotateGuestCartIdentity(): Promise<void> {
  try {
    const cookieStore = await cookies();
    cookieStore.delete(CART_NOTICE_COOKIE);
    await issueGuestCartCookie();
  } catch (error) {
    reportServerError("auth.sign_out_guest_rotation_failed", {}, error);
    try {
      (await cookies()).delete(SESSION_CART_ID_COOKIE);
    } catch (deleteError) {
      reportServerError("auth.sign_out_guest_cookie_delete_failed", {}, deleteError);
    }
  }
}
