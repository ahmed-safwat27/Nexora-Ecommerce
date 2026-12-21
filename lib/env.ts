import "server-only";
import { z } from "@/lib/zod";

const optionalSecret = z.preprocess((value) => value === "" ? undefined : value, z.string().trim().min(1).optional());
const optionalPositiveInteger = z.preprocess((value) => value === "" ? undefined : value, z.coerce.number().int().positive().optional());

/**
 * Server-only environment schema.
 *
 * Next.js inlines `NEXT_PUBLIC_*` variables into the client bundle at build
 * time via static `process.env.NEXT_PUBLIC_X` references, so those still
 * live in `lib/constants` where both server and client code can read them.
 * This module is for variables that must never reach the browser (database
 * credentials) and for server-only config that benefits from validation
 * and type coercion (e.g. numeric limits).
 *
 * Importing `server-only` makes any accidental import from a Client
 * Component fail the build instead of leaking secrets at runtime.
 */
const envSchema = z
  .object({
    DATABASE_URL: z
      .string()
      .trim()
      .min(1, "DATABASE_URL is required")
      .refine(
        (value) => value.startsWith("postgres://") || value.startsWith("postgresql://"),
        "DATABASE_URL must be a PostgreSQL connection string"
      ),
    LATEST_PRODUCTS_LIMIT: z.coerce.number().int().positive().default(4),
    NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
    NEXT_PUBLIC_APP_URL: z.string().url().default("http://localhost:3000"),
    // Auth.js v5 reads this as `AUTH_SECRET` (not the old v4 `NEXTAUTH_SECRET`
    // name). It signs/encrypts JWTs and session cookies, so a missing value
    // must never silently fall back to an insecure default — see the
    // cross-field refinement below, which requires it outside development.
    AUTH_SECRET: z.string().trim().min(1).optional(),
    AUTH_TRUST_HOST: z
      .enum(["true", "false"])
      .transform((value) => value === "true")
      .optional(),
    CLOUDINARY_CLOUD_NAME: z.string().trim().min(1).optional(),
    CLOUDINARY_API_KEY: z.string().trim().min(1).optional(),
    CLOUDINARY_API_SECRET: z.string().trim().min(1).optional(),
    PAYMENT_PROVIDER: z.enum(["COD", "PAYMOB"]).default("COD"),
    PAYMOB_BASE_URL: z.string().url().default("https://accept.paymob.com"),
    PAYMOB_SECRET_KEY: optionalSecret,
    PAYMOB_PUBLIC_KEY: optionalSecret,
    PAYMOB_HMAC_SECRET: optionalSecret,
    PAYMOB_INTEGRATION_ID: optionalPositiveInteger,
  })
  .refine((data) => data.NODE_ENV === "development" || !!data.AUTH_SECRET, {
    message:
      "AUTH_SECRET is required outside development (generate one with `npx auth secret`)",
    path: ["AUTH_SECRET"],
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === "production") {
      const appUrl = new URL(data.NEXT_PUBLIC_APP_URL);
      if (appUrl.protocol !== "https:" || ["localhost", "127.0.0.1"].includes(appUrl.hostname)) {
        ctx.addIssue({ code: "custom", path: ["NEXT_PUBLIC_APP_URL"], message: "NEXT_PUBLIC_APP_URL must be a public HTTPS URL in production" });
      }
    }
    if (data.PAYMENT_PROVIDER !== "PAYMOB") return;
    for (const key of ["PAYMOB_SECRET_KEY", "PAYMOB_PUBLIC_KEY", "PAYMOB_HMAC_SECRET", "PAYMOB_INTEGRATION_ID"] as const) {
      if (!data[key]) ctx.addIssue({ code: "custom", path: [key], message: `${key} is required when PAYMENT_PROVIDER=PAYMOB` });
    }
    // Credentials are sent to this address, so it must be HTTPS. Failing at startup is safer than failing on the first payment.
    if (!data.PAYMOB_BASE_URL.startsWith("https://")) ctx.addIssue({ code: "custom", path: ["PAYMOB_BASE_URL"], message: "PAYMOB_BASE_URL must use HTTPS when PAYMENT_PROVIDER=PAYMOB" });
  });

function loadEnv() {
  const parsed = envSchema.safeParse(process.env);

  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `  - ${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("\n");

    // Fail fast with a clear message instead of letting a missing
    // DATABASE_URL surface as an opaque connection error deep in Prisma.
    throw new Error(
      `Invalid environment variables. Check your .env file against .env.example:\n${issues}`
    );
  }

  return parsed.data;
}

export const env = loadEnv();
