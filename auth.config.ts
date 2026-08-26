import type { NextAuthConfig } from "next-auth";

import { env } from "@/lib/env";

/**
 * Edge-safe base config, shared by the full Auth.js instance (`auth.ts`)
 * and the lightweight instance `proxy.ts` builds for itself. (Next.js 16
 * renamed `middleware.ts` to `proxy.ts`; the same edge-safety concerns
 * this file was written for still apply to that file.)
 *
 * `proxy.ts` historically ran in the Edge Runtime, which doesn't support
 * Node.js built-ins. `auth.ts` pulls in `@auth/prisma-adapter` ->
 * `lib/prisma.ts` -> `pg`/`@prisma/client`, and `bcryptjs` for the
 * Credentials provider — all Node-only. Importing `@/auth` from the
 * proxy previously broke the Edge build ("A Node.js module is loaded...
 * not supported in the Edge Runtime"). Keeping the adapter and providers
 * out of this shared config (and out of anything the proxy imports) fixes
 * that: the proxy only needs to decode the JWT session cookie, not talk
 * to the database or hash a password.
 */
export const authConfig = {
  pages: {
    signIn: "/auth/signin",
    error: "/auth/error",
  },

  session: {
    strategy: "jwt",
    maxAge: 30 * 24 * 60 * 60,
  },

  // Populated with CredentialsProvider in `auth.ts`. Left empty here so
  // this file never needs a Node-only provider implementation.
  providers: [],

  // `lib/env.ts` requires AUTH_SECRET outside development, so this is only
  // ever undefined in local dev — Auth.js falls back to a warned, ephemeral
  // secret in that case. Never hardcode a literal fallback here.
  secret: env.AUTH_SECRET,
  trustHost: env.AUTH_TRUST_HOST,

  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id;
        token.role = user.role;
      }

      return token;
    },

    async session({ session, token }) {
      if (
        session.user &&
        typeof token.id === "string" &&
        typeof token.role === "string"
      ) {
        session.user.id = token.id;
        session.user.role = token.role;
      }

      return session;
    },
  },
} satisfies NextAuthConfig;
