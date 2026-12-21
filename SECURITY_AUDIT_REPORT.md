# Security remediation report (Phase 2 finalization)

## Dependency changes made (all within existing semver majors, lockfile updated)
| Package | Before | After | Reason |
|---|---|---|---|
| next | 16.3.2 | 16.4.6 | Image Optimization SSRF (affected >=16.0.0 <16.3.8) and the later 16.4.x fixes. Peers checked: react ^19 (installed 19.2.4), Node >=20.9 (22), next-auth beta.32 accepts ^16. |
| eslint-config-next | 16.3.x | 16.4.6 | Kept in lockstep with next. |
| zod | 4.4.x | 4.6.7 | Advisory fixed in 4.6.6+. Same ^4 major; validators unchanged. |
| shadcn | 4.x (older) | 4.23.0 | Removed the MCP SDK / express / hono / undici / qs chain (incl. the only critical). Still ships `dist/tailwind.css`, which `globals.css` imports. |
| typescript-eslint family, brace-expansion, fast-uri, ip-address, js-yaml, source-map-js, systeminformation | various | latest in range | Targeted `npm update` by name (patch/minor, lint/build/CLI tooling). |

`npm audit fix --force` was NOT used. Prisma, @prisma/client and @prisma/adapter-pg were deliberately left untouched (see below).

## Result: 31 findings -> 8 (0 critical, 4 high, 4 moderate)
| Sev | Package (installed) | Advisory | Dependency path | Scope | Applicable to Nexora? |
|---|---|---|---|---|---|
| high | effect 3.20.0 | GHSA-7589-6fvf-x4pw (ReDoS in Schema.TemplateLiteral) | prisma > @prisma/config > effect | devOptional (Prisma CLI) | No. The app never uses Effect Schema; it is only loaded by the Prisma CLI config loader. |
| high | mysql2 3.15.3 | GHSA-3f6p-5ww8-9rcr, GHSA-rgwj-5xj2-c3m3 | prisma > mysql2 | devOptional (Prisma CLI) | No. Nexora uses PostgreSQL (`@prisma/adapter-pg`); no MySQL connection exists. |
| high | @prisma/config 7.9.1, prisma 7.9.1 | via effect / mysql2 | prisma | devOptional | Same as above (CLI tooling only). |
| moderate | minimatch 10.2.6 | GHSA-g3hv-75wg-m249 (glob DoS) | shadcn > ts-morph > @ts-morph/common > minimatch | prod-listed, CLI | No. Needs attacker-controlled glob patterns; the shadcn CLI is never executed by the app, only its static CSS is consumed at build time. |
| moderate | @ts-morph/common 0.27.0, ts-morph 26.0.0, shadcn 4.23.0 | via minimatch | shadcn | prod-listed, CLI | Same as above. |

### Why these 8 remain
* **Prisma chain** - npm reports a fix (prisma >= 7.10.1) but a blanket fix moves the CLI/engines without `@prisma/client`, leaving a mismatched pair against the committed generated client (`lib/generated`). It must be upgraded together and `prisma generate` re-run, which needs network access to Prisma's binary host (blocked in the review sandbox). Recommended locally: `npm install prisma@latest @prisma/client@latest @prisma/adapter-pg@latest && npx prisma generate`, then run the full verification in LOCAL_VERIFICATION_GUIDE.md.
* **shadcn chain** - 4.23.0 is the latest release; npm's suggested "shadcn@1.0.0" is a downgrade and not a fix. `shadcn` is listed under `dependencies` but is used only for a build-time CSS import; moving it to `devDependencies` would keep it out of production installs (not done, to avoid changing dependency classification unreviewed).

## Authorization finding fixed during verification (not an npm advisory)
Admin authorization was enforced only in `app/(root)/admin/layout.tsx`. Next.js renders pages in parallel with their layouts, so a signed-in **non-admin** requesting e.g. `/admin/customers` received the customer list (names, emails, dates) inside the streamed RSC payload while seeing a 404 page. Server Actions and admin API routes were already guarded (no unauthorized writes).
Fix: `lib/admin-guard.ts` (`requireAdminPage`) called first in the 11 unguarded admin pages (the two detail pages already checked the role). Verified live: non-admin sessions receive no admin data on any admin page; admins unchanged; anonymous users redirected to sign-in. Regression test: `tests/admin-guard.test.ts`.
Note: the HTTP status for a non-admin is still 200 (the 404 UI is streamed after headers); this is cosmetic, no data is exposed.

## Public endpoints (proxy allow-list)
`/api/locale` (POST only) and `/api/search` (GET only) are public by exact path match; other methods return 405; similarly-prefixed paths stay protected (tests in `tests/auth-utils.test.ts`, `tests/public-api.test.ts`). `/api/search` keeps its 90 req/min/IP limit; `/api/locale` now has a 30 req/min/IP limit (live-tested: 30x200 then 429).
