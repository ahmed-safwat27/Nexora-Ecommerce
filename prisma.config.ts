// This file configures the Prisma CLI (generate, migrate, db seed, studio).
// Prisma 7 no longer auto-loads `.env` files or auto-runs seeding after a
// migration, so both are wired up explicitly below.
import "dotenv/config";
import { defineConfig, env } from "prisma/config";

// `prisma generate` only reads prisma/schema.prisma to emit the client — it
// never opens a database connection — so it doesn't need a resolvable
// DATABASE_URL. That matters because it also runs as this project's
// `postinstall` step, and requiring DATABASE_URL there would make a plain
// `npm install` fail on a fresh clone, before `.env` has even been created.
//
// Every other CLI command (migrate, db, studio) does real work against the
// database and must keep failing fast via `env("DATABASE_URL")` if it's
// missing, exactly as before. This placeholder is never a usable
// connection string, so a command that actually needs the database will
// still fail loudly if it's ever run without DATABASE_URL set.
const isGenerateOnly = process.argv.includes("generate");

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
    // Enables `npx prisma db seed` (and `prisma migrate reset`'s seed step)
    // to run the same script as `npm run seed`.
    seed: "tsx db/seed.ts",
  },
  datasource: {
    url: isGenerateOnly
      ? process.env.DATABASE_URL ?? "postgresql://unset:unset@localhost:5432/unset"
      : env("DATABASE_URL"),
  },
});
