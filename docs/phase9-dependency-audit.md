# Phase 9 dependency audit (fresh, against the Phase 8 `package-lock.json`)

Date of audit: 2026-12-20. Tool: `npm audit` (npm registry advisory database as of that date). The Phase 8 report said 0 Critical / 4 High /
4 Moderate; a separate AI-2.1 audit reported different advisories including a Critical `cross-spawn`. Those came from different trees and
different dates. **This is a fresh audit of the exact Phase 8 lockfile; neither older count is used.**

| | Critical | High | Moderate | Total |
|---|---|---|---|---|
| Phase 8 lockfile, audited today | **1** | 4 | 5 | 10 |
| After Phase 9 in-range lockfile update | **0** | 4 | 4 | 8 |

## What changed (lockfile only; `package.json` byte-identical; no `--force`, no `audit fix`)
`npm update cross-spawn semver minimatch --package-lock-only`, then `npm ci` (reproducible: succeeds from the committed lockfile), `prisma generate`,
`tsc`, ESLint and all tests re-run.

| Package | Before | After | Why safe |
|---|---|---|---|
| `cross-spawn` | 7.0.6 (**Critical**, Windows batch-file command injection) | 7.1.2 (published 2026-11-29, ≥14 days) | patch within every dependent's range |
| `semver` | 6.3.1 / 7.8.5 | 6.3.2 / 7.8.6 | patch within range |
| `minimatch` (one copy) | 11.0.9 | 11.0.19 | within range |

## Remaining advisories (all pinned by a parent, no in-range fix)

| Package (installed) | Sev | Direct? | Pinned by | Advisory | Runtime exposure in Nexora | Remediation |
|---|---|---|---|---|---|---|
| `effect` 3.20.0 | High | no | `@prisma/config@7.9.1` pins exactly `3.20.0` (7.10.1 still does) | ReDoS in `Schema.TemplateLiteral` regex, GHSA-7589-6fvf-x4pw (fixed >3.22.0) | **None.** `effect` loads only inside the Prisma CLI's `prisma.config.ts` loader. No path to it in the server bundle (searched `.next/server`). | needs a Prisma release that bumps its pin; an `overrides` entry would force an untested version into the CLI |
| `mysql2` 3.15.3 | High | no | `prisma@7.9.1` pins exactly `3.15.3` (fixed in `prisma@7.10.1`, which pins 3.24.4) | auth-plugin downgrade; unbounded zlib inflate (GHSA-3f6p-5ww8-9rcr, GHSA-rgwj-5xj2-c3m3) | **None.** Both need a **MySQL** server connection. Nexora is PostgreSQL-only (`@prisma/adapter-pg`). Not in the server bundle. | upgrade Prisma (below) |
| `@prisma/config` 7.9.1, `prisma` 7.9.1 | High | prisma: yes | roll-up of the two above | (via effect, mysql2) | none (CLI) | upgrade Prisma |
| `minimatch` 10.2.6 (nested), 3.1.5 not affected | Moderate | no | `@ts-morph/common@0.27.0` | ReDoS / escape (GHSA-c859-jr93-m5j4, GHSA-g3hv-75wg-m249) | none (dev tooling) | follows ts-morph |
| `@ts-morph/common` 0.27.0, `ts-morph` 26.0.0, `shadcn` 4.23.0 | Moderate | shadcn: yes | `shadcn@4.23.0` | via minimatch | none: `shadcn` is a component-scaffolding CLI, never imported by the app | move to `devDependencies`; wait for a shadcn release with `ts-morph@28` |

**Finding:** `prisma` and `shadcn` are declared under `dependencies`, which is why `npm audit --omit=dev` still reports all eight. They are build/CLI tools. Moving
`shadcn` to `devDependencies` is safe; `prisma` is needed at build for `generate`, so moving it depends on the deployment's install policy. **Not changed** (it
alters what a production install contains; OWNER/INFRASTRUCTURE decision).

### Prisma upgrade: why it was not done here
Aligned `prisma`, `@prisma/client` and `@prisma/adapter-pg` 7.10.1 would clear `mysql2` but **not** `effect` (7.10.1 still pins `effect@3.20.0`), so it would not zero the High count.
More importantly, a Prisma minor upgrade must be verified with the **official schema engine** (migrate deploy/diff, engine/client consistency), which is unreachable in this
environment. Upgrading without that verification would trade an unexploitable advisory for an unverified migration toolchain. Plan: upgrade the three packages together on a machine
that can reach `binaries.prisma.sh`, run `prisma generate`, `migrate deploy` on an empty database, `migrate diff`, all tests, then re-audit. Status: **INFRASTRUCTURE_REQUIRED**.

### Other
* `cross-spawn`/`semver`/`minimatch` fixes are lockfile-only; `npm ci` from the final lockfile is part of the release gate.
* No downgrade, no `--force`, no unreviewed version taken from npm's suggestion; versions were checked for publish date (≥14 days) before use.
* Accepted risk: 4 High + 4 Moderate remain, all CLI/dev-tool, with no execution path in the deployed application. Re-audit before release; the advisory database changes daily.
