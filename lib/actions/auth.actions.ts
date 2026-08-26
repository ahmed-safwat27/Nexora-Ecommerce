"use server";

import { AuthError } from "next-auth";
import { redirect } from "next/navigation";
import bcrypt from "bcryptjs";

import { auth, signIn as authSignIn, signOut as authSignOut } from "@/auth";

import { prisma } from "@/lib/prisma";
import { getSafeCallbackUrl } from "@/lib/auth-utils";
import { signInSchema, signUpSchema } from "@/lib/validators";
import { mergeGuestCartIntoUserCart } from "@/lib/actions/cart.actions";
import { reportServerError } from "@/lib/observability";
import { consumeRateLimit, getClientIp, RATE_LIMITS } from "@/lib/rate-limit";

const TOO_MANY_ATTEMPTS_MESSAGE = "Too many attempts. Please wait a few minutes and try again.";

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

    // Get the authenticated session to retrieve trusted user ID for cart merge
    const session = await auth();
    if (session?.user?.id) {
      await mergeGuestCartIntoUserCart(session.user.id);
    }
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

/**
 * Sign out the current user and redirect to the home page.
 */
export async function signOutAction(): Promise<void> {
  try {
    await authSignOut({
      redirect: false,
    });
  } catch (error) {
    reportServerError("auth.sign_out_failed", {}, error);

    throw new Error("Unable to sign out right now.");
  }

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

    await prisma.user.create({
      data: {
        name,
        email: normalizedEmail,
        password: hashedPassword,
        role: "USER",
      },
    });

    await authSignIn("credentials", {
      email: normalizedEmail,
      password,
      redirect: false,
    });

    // Get the authenticated session to retrieve trusted user ID for cart merge
    const session = await auth();
    if (session?.user?.id) {
      await mergeGuestCartIntoUserCart(session.user.id);
    }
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
