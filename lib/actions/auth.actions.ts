"use server";

import { AuthError, type Session } from "next-auth";
import { redirect } from "next/navigation";
import bcrypt from "bcryptjs";

import { auth, signIn as authSignIn, signOut as authSignOut } from "@/auth";

import { prisma } from "@/lib/prisma";
import { getSafeCallbackUrl } from "@/lib/auth-utils";
import { signInSchema, signUpSchema } from "@/lib/validators";
import { mergeGuestCartFromCookie, readGuestSessionCartId, retireAbandonedGuestCart, rotateGuestCartIdentity } from "@/lib/cart-merge";
import { reportServerError } from "@/lib/observability";
import { consumeRateLimit, getClientIp, RATE_LIMITS } from "@/lib/rate-limit";

const TOO_MANY_ATTEMPTS_MESSAGE = "Too many attempts. Please wait a few minutes and try again.";

/**
 * Merge the browser's guest cart into the account that just authenticated.
 *
 * `auth()` cannot be used for this: Auth.js issues the session cookie on the
 * response, and `auth()` reads the incoming request, so it returns null for the
 * rest of the request that performed the sign-in (observed in the running app).
 * The caller passes an id it has already established server-side. A failure here
 * is logged and swallowed on purpose: the customer IS signed in, and the guest
 * cart and cookie are left intact so the merge is retried on their next cart
 * request.
 */
async function mergeCartAfterAuthentication(resolveUserId: () => Promise<string | null | undefined>) {
  try {
    const userId = await resolveUserId();
    if (userId) await mergeGuestCartFromCookie(userId);
  } catch (error) {
    reportServerError("auth.cart_merge_failed", {}, error);
  }
}

export type AuthActionState = {
  success?: boolean;
  error?: string;
  fieldErrors?: Record<string, string[]>;
};

/**
 * Sign in using the Credentials provider.
 */
export async function signInAction(
  _prevState: AuthActionState | null,
  formData: FormData,
): Promise<AuthActionState> {
  const rawEmail = formData.get("email");
  const rawPassword = formData.get("password");
  const rawCallbackUrl = formData.get("callbackUrl");

  const parsed = signInSchema.safeParse({
    email: typeof rawEmail === "string" ? rawEmail : "",
    password: typeof rawPassword === "string" ? rawPassword : "",
  });

  if (!parsed.success) {
    return {
      success: false,
      fieldErrors: parsed.error.flatten().fieldErrors,
      error: "Please correct the highlighted fields and try again.",
    };
  }

  const callbackUrl = getSafeCallbackUrl(
    typeof rawCallbackUrl === "string" ? rawCallbackUrl : null,
  );

  // Rate limit before touching the database or bcrypt: an IP-based limit
  // catches scripted flooding from one source, and an email-based limit
  // catches credential stuffing that rotates source IPs but targets a
  // fixed list of accounts. Both checks run and both must pass — but the
  // response is identical either way (and identical to an invalid
  // password below) so a caller can't tell which limiter tripped, or
  // whether the account exists at all.
  const ip = await getClientIp();
  const ipLimit = consumeRateLimit(`login:ip:${ip}`, RATE_LIMITS.LOGIN_PER_IP);
  const emailLimit = consumeRateLimit(
    `login:email:${parsed.data.email}`,
    RATE_LIMITS.LOGIN_PER_EMAIL,
  );
  if (!ipLimit.allowed || !emailLimit.allowed) {
    return { success: false, error: TOO_MANY_ATTEMPTS_MESSAGE };
  }

  try {
    await authSignIn("credentials", {
      email: parsed.data.email,
      password: parsed.data.password,
      redirect: false,
    });

    // authSignIn resolved, so these credentials were verified in THIS request.
    // Identify the account the same way Auth.js's authorize() does (same
    // normalization) rather than trusting any client-supplied id.
    await mergeCartAfterAuthentication(async () => {
      const account = await prisma.user.findUnique({
        where: { email: parsed.data.email.toLowerCase().trim() },
        select: { id: true },
      });
      return account?.id;
    });
  } catch (error) {
    if (error instanceof AuthError) {
      return {
        success: false,
        error: "Invalid email or password.",
      };
    }

    reportServerError("auth.sign_in_failed", {}, error);

    return {
      success: false,
      error: "Unable to sign in right now. Please try again later.",
    };
  }

  // IMPORTANT:
  // redirect() must stay outside the try/catch because Next.js
  // implements redirect() by throwing an internal NEXT_REDIRECT signal.
  redirect(callbackUrl);
}

const SIGN_OUT_FAILED_MESSAGE = "Unable to sign out right now.";

/**
 * Sign out the current user and redirect to the home page.
 *
 * Guest-cart isolation: a guest cart cookie can outlive a failed sign-in merge (kept so the merge can
 * be retried). Left alone it would become the next person's cart on this browser, so this action
 * FAILS CLOSED: it never completes a sign-out unless that guest identity has been retired.
 *
 * Sequence (the failure result is the project's existing one for this action: a thrown
 * "Unable to sign out right now." with no redirect, which leaves the user signed in):
 *  1. Inspect the trusted server-side session. Three distinct outcomes:
 *       - a session  -> continue;
 *       - `null`     -> an anonymous caller: nothing to isolate, sign-out proceeds, the visitor's own
 *                       guest cart is left alone;
 *       - `auth()` throws -> state unknown: FAIL (an exception is never treated as "anonymous").
 *  2. Capture the browser's guest identifier BEFORE the merge (a successful merge deletes the cookie).
 *     An unreadable cookie store FAILS the action.
 *  3. Best-effort final merge into the trusted user id (only when the session carries one). Never throws;
 *     a failure is logged and the guest cart is simply abandoned in step 4.
 *  4. Retire the old guest identity (re-key any abandoned guest row to an unreachable `retired_<uuid>`).
 *     "No cart to retire" is success; a database failure FAILS the action BEFORE Auth.js sign-out.
 *  5. Auth.js sign-out. If it fails the user stays signed in; the retirement of step 4 already
 *     happened, so a retry is safe (see the partial-failure note below).
 *  6. Only now rotate the browser to a fresh anonymous guest identifier and drop the leaving user's
 *     notices (hygiene; cannot expose anything), then redirect.
 *
 * Partial failure: if step 5 fails after step 4, the abandoned guest cart (whose merge had already failed)
 * stays retired and is not recovered on retry; the user's account cart is untouched. Retrying finds no
 * guest cart behind the old id (merge "none", retirement "none") and completes normally.
 */
export async function signOutAction(): Promise<void> {
  let session: Session | null;
  try {
    session = await auth();
  } catch (error) {
    reportServerError("auth.sign_out_session_read_failed", {}, error);
    throw new Error(SIGN_OUT_FAILED_MESSAGE);
  }

  const signedIn = session != null;
  const userId = session?.user?.id ?? null;

  if (signedIn) {
    let guestIdBeforeMerge: string | null;
    try {
      guestIdBeforeMerge = await readGuestSessionCartId();
    } catch (error) {
      reportServerError("auth.sign_out_guest_identity_read_failed", { userId }, error);
      throw new Error(SIGN_OUT_FAILED_MESSAGE);
    }

    if (userId) {
      // Never throws. A failure is logged and must not block the sign-out; step 4 retires the guest cart.
      const merge = await mergeGuestCartFromCookie(userId);
      if (merge.status === "failed") {
        reportServerError("auth.sign_out_cart_merge_failed", { userId }, new Error("Guest cart merge failed during sign-out"));
      }
    }

    try {
      await retireAbandonedGuestCart(guestIdBeforeMerge);
    } catch (error) {
      reportServerError("auth.sign_out_guest_retire_failed", { userId }, error);
      throw new Error(SIGN_OUT_FAILED_MESSAGE);
    }
  }

  try {
    await authSignOut({
      redirect: false,
    });
  } catch (error) {
    reportServerError("auth.sign_out_failed", {}, error);

    throw new Error(SIGN_OUT_FAILED_MESSAGE);
  }

  if (signedIn) await rotateGuestCartIdentity();

  redirect("/");
}

/**
 * Create a new credentials-based user account.
 */
export async function signUpAction(
  _prevState: AuthActionState | null,
  formData: FormData,
): Promise<AuthActionState> {
  const rawName = formData.get("name");
  const rawEmail = formData.get("email");
  const rawPassword = formData.get("password");
  const rawConfirmPassword = formData.get("confirmPassword");

  const parsed = signUpSchema.safeParse({
    name: typeof rawName === "string" ? rawName : "",
    email: typeof rawEmail === "string" ? rawEmail : "",
    password: typeof rawPassword === "string" ? rawPassword : "",
    confirmPassword:
      typeof rawConfirmPassword === "string" ? rawConfirmPassword : "",
  });

  if (!parsed.success) {
    return {
      success: false,
      fieldErrors: parsed.error.flatten().fieldErrors,
      error: "Please correct the highlighted fields and try again.",
    };
  }

  const { name, email, password } = parsed.data;
  const normalizedEmail = email.toLowerCase().trim();

  // IP-based only: there's no existing account yet to key an email-based
  // limit on, and this is what actually bounds mass account-creation
  // scripts (the thing this limit exists to stop).
  const ip = await getClientIp();
  const signupLimit = consumeRateLimit(`signup:ip:${ip}`, RATE_LIMITS.SIGNUP_PER_IP);
  if (!signupLimit.allowed) {
    return { success: false, error: TOO_MANY_ATTEMPTS_MESSAGE };
  }

  try {
    const existingUser = await prisma.user.findUnique({
      where: {
        email: normalizedEmail,
      },
    });

    if (existingUser) {
      return {
        success: false,
        fieldErrors: {
          email: ["An account with this email already exists."],
        },
        error: "An account with this email already exists.",
      };
    }

    const hashedPassword = await bcrypt.hash(password, 12);

    const createdUser = await prisma.user.create({
      data: {
        name,
        email: normalizedEmail,
        password: hashedPassword,
        role: "USER",
      },
      select: { id: true },
    });

    await authSignIn("credentials", {
      email: normalizedEmail,
      password,
      redirect: false,
    });

    // The new account's id comes from the row this request just created.
    await mergeCartAfterAuthentication(async () => createdUser.id);
  } catch (error) {
    if (error instanceof AuthError) {
      return {
        success: false,
        error: "Unable to sign you in after creating your account.",
      };
    }

    reportServerError("auth.sign_up_failed", {}, error);

    return {
      success: false,
      error: "Unable to create your account right now. Please try again later.",
    };
  }

  // Keep redirect outside try/catch.
  redirect("/");
}
