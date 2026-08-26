import "server-only";

import { Pool } from "pg";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client";
import { env } from "./env";

/**
 * `@prisma/adapter-pg` runs on `pg`, which depends on Node.js APIs and is
 * not Edge-runtime compatible. Anything importing this module must run in
 * a Node.js server context (Server Components, Server Actions, or Route
 * Handlers with `export const runtime = "nodejs"`, which is the default).
 *
 * `max` is kept low deliberately: serverless platforms spin up many
 * short-lived function instances, each holding its own pool, so a large
 * per-instance pool can exhaust the database's total connection limit
 * under concurrent load. Point `DATABASE_URL` at Neon's pooled
 * (`-pooler`) endpoint so PgBouncer absorbs the rest.
 */
const pool = new Pool({
  connectionString: env.DATABASE_URL,
  max: 5,
  idleTimeoutMillis: 10_000,
});

const adapter = new PrismaPg(pool);

const globalForPrisma = globalThis as unknown as {
  prisma?: PrismaClient;
};

/**
 * Singleton Prisma Client, reused across the app.
 *
 * In development, Next.js's module hot-reloading would otherwise create a
 * fresh `PrismaClient` (and connection pool) on every file save. Caching
 * the instance on `globalThis` survives reloads and avoids exhausting the
 * database's connection limit. In production, each serverless invocation
 * gets its own module scope, so this is effectively a per-instance
 * singleton there too — never construct a second `PrismaClient` elsewhere.
 */
export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    adapter,
    log: env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

if (env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
}
