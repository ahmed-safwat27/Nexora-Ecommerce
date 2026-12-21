# Nexora: Phase 9 + AI-2.1 Competition Preview Integration Report

Status vocabulary: **PASS**, **FAIL**, **BLOCKED**, **NOT_TESTED**, **DEFERRED**, **COMING_SOON**, **OWNER_INPUT_REQUIRED**.
Nothing here is reported as complete unless it was executed in this session. **This preview is not production-ready and makes no
production-readiness claim.** It is a locally runnable demo for a judging panel.

**Overall:** integration of both checkpoints **PASS**; automated gates **PASS**; browser QA **PASS** (Chromium only); the official Prisma
engine checks remain **BLOCKED** in the authoring sandbox; real Paymob, Google Maps, physical devices and screen readers **NOT_TESTED**.

---

## 1. Source verification: PASS

| | Source A: Track A Phase 9 | Source B: Track B AI-2.1 |
|---|---|---|
| Archive | `b5e1f3a1-Nexora_PHASE9_checkpoint.zip` | `169b19c9-Nexora_TRACKB_AI2_1_checkpoint.zip` |
| SHA-256 (full) | `e7085fa9acb9c75b6396da893ed73acb723a7fab7ea65d7bb6f172943983ef9a` (= expected) | `38b60e66ba635f8fe43d281a8d2c1d289e6b13a12ae229dfd31c1e7db3393776` (= expected) |
| ZIP integrity | `unzip -t` clean, 2,082 entries | `unzip -t` clean, 2,123 entries |
| Branch | `track-a/phase-9-qa-production-readiness` | `track-b/ai-2.1-customer-readiness` |
| HEAD (full) | `b2d2222048ad4caa16d4dd5b0d6d25f730929000` | `a49ef6462d2a57637bb9b10aa503b2eebef32958` |
| Tag | `phase9-checkpoint` -> `b2d2222` | none (none required) |
| History | 12 commits, 0 merges, root `c17b77e`, chain Phase 7 -> 8 -> 9 verified | 40 commits, 0 merges, root `e2baad3`, chain AI-1 `0322974` -> AI-1.1 `410982d` -> AI-2 `b4a46f1` -> AI-2.1 `a49ef64` verified |
| Working tree | clean | clean |

Both archives were extracted into read-only directories and a SHA-256 manifest of all 1,282 source files was taken; it was re-verified at the end of the work
(unchanged). The original ZIPs were re-hashed at the end (unchanged). No source checkpoint was modified and nothing was pushed anywhere.
Mandatory documents read: `docs/PHASE9_TRACK_C_INTEGRATION_HANDOFF.md` (full), `docs/phase9-owner-decisions.md`, `CHECKPOINT_PHASE9.md`, `CHECKPOINT_AI2_1.md`,
`docs/nexora-intelligence.md`, `LOCAL_VERIFICATION_GUIDE.md`; the Phase 9 security review (CSP, rate-limit, RSC sections) was consulted.
The old Phase 8 + AI-2.1 preview was **not** used as a foundation.

## 2. Full SHA-256 values

| Artifact | SHA-256 |
|---|---|
| Phase 9 ZIP | `e7085fa9acb9c75b6396da893ed73acb723a7fab7ea65d7bb6f172943983ef9a` |
| AI-2.1 ZIP | `38b60e66ba635f8fe43d281a8d2c1d289e6b13a12ae229dfd31c1e7db3393776` |
| Phase 4F baseline ZIP (explicit merge base) | `5edd113ce9019975e59c83aca24195db74077715aab1b9a2ed2bc59d2e435fe2` (**the 4F ZIP was never supplied**; the value is the one recorded in Track B's history. The base is evidenced by tree comparison, see section 3, not hash-verified) |
| Preview ZIP / bundle | in `SHA256SUMS_PHASE9_AI2.1_COMPETITION_PREVIEW.txt` next to the deliverables (a file cannot contain its own hash) |

## 3. Git strategy: PASS

* The two histories are **unrelated** (roots `c17b77e` and `e2baad3`). No common ancestor was invented, no commit was rewritten, `--allow-unrelated-histories` was **not**
  used blindly: the merge used the Track B root commit `e2baad331c299dfe3548f3b402027ca1558d6ad2` (a snapshot of the Phase 4F tree) as an **explicit content-level merge base**.
* Base validation against both real trees: 507/507 4F files exist in Track A's root; 462 byte-identical, 45 differing files all explained (36 documented by Track A's Phase 5-6.1 docs,
  9 benign skip-reason test edits). Track A changed 151 added / 77 modified / 10 deleted files since 4F, Track B 93 added / 12 modified; **only 8 paths overlap**.
* Command: `git merge-tree --write-tree --allow-unrelated-histories --merge-base=e2baad3 b2d2222 a49ef64` (exit 1, 6 content conflicts) -> tree materialised with `git read-tree`,
  conflicts hand-resolved, then a real two-parent commit via `git commit-tree -p <A> -p <B>`.
* Branch: `integration/phase9-ai2.1-competition-preview`. Phase 9 is the primary Track A foundation.

## 4. Final commits: PASS

| Commit | Hash | Purpose |
|---|---|---|
| **Merge commit** | `f5b6474414046bc09575e7f087e744e1406de113` | parents: (1) `b2d2222048ad4caa16d4dd5b0d6d25f730929000` Phase 9, (2) `a49ef6462d2a57637bb9b10aa503b2eebef32958` AI-2.1 |
| fix | `44340e7072b0006ae5d52cc92890ef183d8975aa` | Track B `lib/intelligence` zod imports -> `@/lib/zod` |
| fix | `ca571f90ff0f51fced1c9c8899de436afecd9570` | cross-track guard reconciliation, Track B migration pin, seam tests, portable Phase 9 QA scripts |
| feature | `feff1470c38bfc4e2312b07edf56dc0553c9027d` | Coming Soon surfaces (customer + administrator) |
| fix | `28c3594da4a6a8473e93f9d77d2bf8ca2097963f` | Arabic copy keeps the brand name Latin |
| docs/tools | `3d45d9ae49951b316a991ef79c1981761b6cebc5` | local guide, preview QA harness, env notes. **This is the last commit that changes code or tests**, and the commit all test results below were produced on |
| docs | final HEAD | this report and the checkpoint document. The final hash is given in the delivery summary and in `SHA256SUMS_...txt` (a commit cannot name itself) |

The merge commit's own diff against Phase 9 touches only additions plus 12 modified files (`.env.example`, `README.md`, `prisma/schema.prisma`, 5 docs, 3 migration-pin tests, `CHECKPOINT_AI0.md`).

## 5. Conflict analysis: PASS (6 conflicts, all hand-resolved; no app code involved)

| File | Resolution |
|---|---|
| `prisma/schema.prisma` hunk 1 (`model User` relations) | Kept **every** Phase 9 relation (incl. plural `supportConversations`, `supportMessages`, notification and payment-reconciliation relations); added only Track B's `aiConversations AiConversation[]`. Track B's 4F-era singular `supportConversation` was deliberately **not** kept |
| `prisma/schema.prisma` hunk 2 (end of file) | Phase 9 models, then the six Track B AI models appended |
| `tests/checkout-4e-guards.test.ts` | "no migration after 4D" rule became an exact, sorted allow-list of the 10 later-phase migrations (Track A and Track B); any other migration still fails |
| `tests/integration/address-migration-db.test.ts`, `address-rollout-db.test.ts` | same exact union list; unchanged intent |
| `docs/architecture.md`, `docs/release-readiness.md` | both tracks' sections kept verbatim |

Auto-merged cleanly: `README.md`, `docs/roadmap.md`, and all non-overlapping files.

**Post-merge guard reconciliation** (guards were tightened or re-pointed, **none weakened**):
* `tests/customer-proxy-dependency.test.ts`: the AI-2 tripwire (asserted the three anonymous AI paths were *not* public) flipped to assert they **are** public as exact matches; the negative cases that stop the list being broadened are unchanged. Reason: Phase 9 carries Track A's Public AI Routes checkpoint, which is exactly what the tripwire waited for (AI2-T1 resolved).
* `tests/intelligence-guards.test.ts`: (a) "AI-2 migration is the newest" now excludes Track A's explicit later-migration list, keeping the original claim ("newest among those present at AI-2"); (b) "no AI path in `lib/auth-utils.ts`" became **stricter**: exactly three exact-match lines, no prefix match.
* `tests/migration-immutability-phase9.test.ts`: the "new migrations sort after Phase 8's last" rule gets an explicit exception for exactly Track B's three applied migrations, each **checksum-pinned** (`tests/fixtures/track-b-ai-migrations.sha256.json`, hashes from `a49ef64`) and checked for byte-identity, no extra files and not being Phase 8 migrations.
* `tests/csp-phase9.test.ts` untouched; no path exempted. Track B's direct `"zod"` imports were fixed in code instead (`lib/zod.ts` stays the only importer).
* New: `tests/integration/track-c-cross-track-db.test.ts` (notification / support / AI separation, schema seams, cascade seams) and `tests/coming-soon-preview.test.ts`.
* One seam found and documented: `lib/intelligence/customer/policy.ts` imports the **public support-hours constant** from the 4F-era `lib/support.ts` (not Phase 8's `lib/support/`); the seam test allows exactly that edge and forbids any import of Phase 8 conversation/message code or tables from the AI code.
* Phase 9 defect fixed on the way: `scripts/phase9-qa/*` hardcoded `/home/claude/phase9/extracted/...` (3 `tsc` errors anywhere else); made relative.
* No `loading.tsx` was added above pages that decide status; `app/(root)/loading.tsx` and `product/[slug]/loading.tsx` stay deleted (Phase 9 soft-404 rule).
* `package.json` and `package-lock.json` are Phase 9's (Track B changed neither since 4F); no lockfile regeneration needed.

## 6. Prisma and migration analysis

| Check | Result |
|---|---|
| Schema validates (`prisma validate`), client generates | **PASS** (generate with the schema-engine stub only because the engine cannot be downloaded; the client itself is the real one) |
| Migration set | 26 folders = Phase 9's 23 (frozen by `migration-immutability-phase9`) + Track B's 3 (`20261205090000_ai_foundation`, `20261206090000_ai_quota_reservations`, `20261213090000_ai_anonymous_sessions`). Nothing renamed, edited or deleted. **PASS** |
| `20261213090000` prefix collision | Two folders share the timestamp (`..._ai_anonymous_sessions`, `..._payment_reconciliation_and_refunds`). Prisma keys migrations by the full folder name, so this is legal; sorted order puts `ai_anonymous_sessions` first. The two touch disjoint tables. Fresh replay in sorted order succeeded and the schema matches `schema.prisma` (alignment test). **PASS (SQL level)** |
| Fresh database | 26/26 migrations replayed with `psql -v ON_ERROR_STOP=1` on PostgreSQL 16.15: no errors, 30 tables. **PASS (SQL-replay only)** |
| Upgrade of an existing Phase 9 database | database built from Phase 9's own 23 migrations (24 tables) with demo data (2 users, 3 products, 7 variants), then Track B's 3 migrations applied in sorted order: data intact, 30 tables, **schema dump identical** to the fresh replay (only pg_dump's random `\restrict` token lines differ). **PASS (SQL-replay only)** |
| Phase 9 schema changes preserved (JsonB metadata, `updatedAt @default(now())`, Cart indexes) | **PASS** (`schema-catalog-alignment-phase9` passes against the merged schema + database) |
| AI models and relations | six AI models present; `User.aiConversations` back-relation present; user-delete cascades and surviving usage/quota rows verified by `track-c-cross-track-db.test.ts`. **PASS** |
| **Official `prisma migrate status / deploy / diff`** | **BLOCKED.** The schema engine is fetched from `binaries.prisma.sh`, which the sandbox proxy rejects (HTTP 403; re-tried at the end). Per the brief, the result stays BLOCKED **even though the manual SQL replay succeeded**. Track B's own checkpoint reports genuine-engine runs on its own tree; that is not reproduced here. Run `npx prisma migrate deploy` and `npx prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code` on a machine that can reach the engine |
| Risk to record | Existing Phase 9 databases will receive three migrations that sort **before** already-applied ones. `migrate deploy` applies pending migrations by name regardless of position, but that behaviour was **not** verified with the official engine here. Rehearse on a copy before any real upgrade |

No migration was run against any production or shared database.

## 7. Implemented AI functionality (carried over unchanged from AI-1 / 1.1 / 2 / 2.1): PASS

All flags default **off**. Verified in this session (Chromium, development server, Fake Provider, section 10):

* Provider abstraction with the **Fake Provider only** (deterministic, clearly labelled in the UI, refused when `NODE_ENV=production`; no real provider exists).
* Customer assistant, signed in (`/account/assistant`) and anonymous (`/assistant`): conversations, persistence, list/read APIs, usage records, daily quota reservation, tool registry (6 public tools + owner-scoped `getMyOrderStatus`), English and Arabic/RTL UI.
* Administrator assistant (`/admin/assistant`): protected, role re-read from the database each request; its only tool is `getAssistantStatus`.
* Anonymous sessions: `nexora_ai_anon` cookie HttpOnly, SameSite=Strict, Path `/api/ai/public`, 24 h, hash-only storage; same-origin check (foreign `Origin` -> 403); signed-in visitors get 409.
* Feature flags, quota and rate-limit abstraction, customer/admin separation, retention purge with dry run (code present; **no scheduler**, see section 12).
* The AI-2 "public proxy blocker" (AI2-T1) no longer applies: Phase 9 already allow-lists exactly `/assistant`, `/api/ai/public/chat`, `/api/ai/public/session`. Anonymous end-to-end therefore works in demo mode (verified: signed-out POST -> 200, cookie set, reply stored). **AI-2.2 is not implemented and is not claimed.**

## 8. Coming Soon functionality: COMING_SOON

New inert pages (server components, no client state, no form, no fetch, **no API route**, no `loading.tsx`), in the Nexora design system, EN + AR/RTL, with navigation entries:

| Page | Guard | Shows |
|---|---|---|
| `/account/intelligence` | session required (proxy + account layout + page) | **Available** card for the customer assistant (a link only when the feature is enabled, otherwise "Not enabled here"), then Coming Soon: saved product cards, personalized suggestions, advanced language model, hand-off to human support |
| `/admin/intelligence` | `requireAdminPage()` first | **Available** card for the administrator assistant (link only when enabled), then Coming Soon: sales and order insights, inventory and catalog suggestions, automation tools, AI usage analytics, plans and billing |

Rules enforced by `tests/coming-soon-preview.test.ts`: no API/fetch/form/client code; exactly the five AI-2.1 route handlers exist under `app/api/ai`; the only links point to the two real flag-gated assistant pages and render only when enabled; pages are not public; EN/AR keys complete; no dates, prices, vendor or model names promised. Functional AI-2.1 features were **not** converted to Coming Soon. AI-2.2 owner-decision features are **OWNER_INPUT_REQUIRED** (section 12). The public allow-list was not changed.

## 9. Automated test results

All on the code commit `3d45d9a` unless stated; PostgreSQL 16.15, `NODE_ENV=test`.

| Gate | Result |
|---|---|
| `tsc --noEmit` | **PASS** (0 errors) |
| ESLint | **PASS** (0 errors; 1 pre-existing warning, unused `GUARD` in Track B's `scripts/ai2-mutation-check.mjs`) |
| `prisma validate` / `generate` | **PASS** (generate with engine stub, see section 6) |
| Production build (`next build`) | **PASS**; all routes listed including the new pages and the five AI API handlers |
| Full suite with PostgreSQL (`npm test`) | **PASS: 1,944 tests, 0 fail, 0 cancelled** (baselines: Phase 9 alone 1,557; AI-2.1 alone 929 + 438) |
| Same suite with no database | **PASS: 1,210 pass, 0 fail, 5 skipped** (the DB- and HTTP-gated suites; they ran in the DB run) |
| HTTP suites against the production server (`HTTP_TEST_BASE_URL`) incl. `public-ai-routes`, redirects, canonical 200/404 | **PASS: 43/43** |
| Phase 9 guards (`public-ai-routes`, `api-auth-status-phase9`, `http-status-phase9`, `csp-phase9`, `schema-catalog-alignment-phase9`, `migration-immutability-phase9`, `a11y-responsive-phase9`, `admin-guard`) | **PASS**, in intent unmodified except the one documented exemption in `migration-immutability-phase9` |
| `npm audit` | 8 advisories (4 high, 4 moderate), identical to Phase 9's recorded set: `prisma` CLI chain (`@prisma/config`, `effect`, `mysql2`), `shadcn` CLI chain (`ts-morph`, `@ts-morph/common`), `minimatch`. All dev/CLI-only, not in the runtime path; **no fix applied; not resolved**. Status: documented, unchanged |
| Track A and Track B rate-limit key spaces | **PASS for key separation, with a recorded shared-store risk.** The AI limiter (`lib/intelligence/rate-limiter.ts`) wraps Track A's `consumeRateLimit`, so both use the **same per-process in-memory table**, separated only by key prefix (`ai:` versus `login:`, `signup:`, `support:`, `search:`, `locale:`); AI limits are configured in Track B's own file, so Phase 9's `RATE_LIMITS` is untouched. They are **not** separate instances. See section 12, item 3 |

No test was deleted, skipped or weakened to obtain these results.

## 10. Browser QA results: PASS (Chromium only)

Environment: Playwright Chromium (headless) on Linux, production build on `http://localhost:3100` (plus the same build behind a TLS proxy on 3443), disposable database `nexora_preview` seeded with the project's dev seed. Harness: `scripts/preview-qa/`. Screenshots: `docs/preview-qa-screenshots/` (16 representative images).

| Area | Scope | Result |
|---|---|---|
| Storefront (signed out) | 11 pages x EN/AR x 375/768/1280 px | **PASS**: 200/404 as designed, `dir`/`lang` correct, no horizontal overflow, no CSP violation, no broken image, **0 axe WCAG 2.0/2.1 A+AA violations** (375 and 1280) |
| Customer | 10 pages incl. checkout, support, new Coming Soon page | **PASS** (same checks) |
| Administrator | 13 pages incl. products, orders, payments/reconciliation, support inbox, notifications, new Coming Soon page | **PASS** (same checks) |
| Console errors | over HTTPS (TLS proxy) | **0 console errors**, except the expected 404 log on AI pages that are disabled by default |
| Console errors | plain `http://localhost` | signed-out category/cart pages log 2-3 `ERR_SSL_PROTOCOL_ERROR` lines: the CSP's `upgrade-insecure-requests` upgrades link prefetches to https. Cosmetic, pages work, sign-in works (Chrome). CSP not weakened. Use the TLS proxy for a console-clean demo |
| axe negative control | planted `img` without alt, empty button, low contrast, missing title | **PASS**: 4 violations detected, so the zero counts are meaningful |
| AI demo mode (dev server, Fake Provider) | anonymous, customer, admin chat via the real UI in EN and AR; 375 px chat layout | **PASS**: replies stored and shown, RTL correct, no overflow, no page errors |
| AI authorization matrix | signed-out `/api/ai/customer|admin/*` -> 401 JSON; customer -> `/api/ai/admin/chat` 403; customer -> `/admin/assistant`, `/admin/intelligence` 404; foreign Origin on anonymous POST 403; `/api/ai/public/conversations` not allow-listed -> 401 | **PASS** |
| Quota / rate limit | anonymous API: 8 requests OK then `429 rate_limited` | **PASS** (note: per-process limiter, see section 12) |
| Production fail-closed | production build + `NEXORA_AI_ENABLED` + `PROVIDER=fake`: `/assistant`, `/api/ai/public/*` -> 404, log `ai.config.invalid` | **PASS** |
| Authorization on the production build | `/admin/*` anonymous 307, customer 404; admin APIs anonymous 401, customer 403, admin 200 | **PASS** |
| RSC payload isolation (Phase 9 re-run item) | real admin navigation RSC request replayed: admin payload contains admin content (positive control), customer gets a 2.8 KB not-found shell with none, anonymous 307; prefetch shells contain no page content | **PASS** |
| Admin not-found status | not-found admin detail pages return HTTP 200 (non-admins get a real 404) | inherited Phase 9 documented exception; not changed |
| Tablet | 768 px covered in every sweep | **PASS** |

Not done: real Paymob (COD only), Google Maps (fallback only), physical devices, screen readers, Firefox/Safari, load testing: **NOT_TESTED**. The seed contains only 3 products in 4 categories (one category is empty, which exercises the empty state); no demo orders or support threads are seeded.

## 11. Security verification

| Constraint | Result |
|---|---|
| Phase 9 auth behaviour (`/api/*` -> 401 JSON, pages redirect) | **PASS** (guards + live probes) |
| Customer/admin authorization, AI tool authorization, customer data isolation | **PASS** (suite incl. 95-case customer AI evaluation, plus the live matrix above) |
| Public AI route allow-list exactly 3 paths, exact match | **PASS** (stricter guard; nothing added) |
| CSP not weakened (no `'unsafe-inline'`, no new hosts, no exemption from `csp-phase9`) | **PASS** |
| No secrets in repo; `.env` ignored; demo passwords are throw-away | **PASS** |
| Unfinished features inaccessible: Coming Soon has no API; flags default off; fake provider refused in production | **PASS** |
| AI quota enforcement | **PASS** (suite; anonymous 429 observed live) |
| Admin AI cannot read support content; AI cannot import support code | **PASS** (seam test) |
| Anonymous multi-instance abuse protection | **NOT FIXED.** The limiter is per process and keyed on forwarded headers; this preview does **not** claim it is resolved |
| Shared limiter table (integration-specific) | **RISK, not fixed.** The table fails open above 50,000 tracked keys (Phase 9 design). Anonymous AI visitors can now add keys (client-influenced address header), so a deliberate flood could push the shared table past the cap and make the per-process limiter, **including login/signup throttling**, fail open on that instance. Not exploited or load-tested here. Mitigation is architectural (shared or edge limiter; Phase 9 owner decision #12) and was out of scope. Keep anonymous AI off outside a controlled room |

## 12. Known limitations

1. **Official Prisma engine: BLOCKED** (section 6).
2. **No real AI provider**: Fake Provider only; **do not describe it as a language model**. The live chat needs the development server; the production build fails closed by design. Advanced providers: DEFERRED (AI-8 in Track B's plan).
3. **Anonymous AI is not safe for an unrestricted audience**: per-process limiter shared with Track A's login/signup/support/search limiters (same in-memory table, fail-open above 50,000 keys, section 11), no edge limiter, shared anonymous ceiling can be consumed by one abuser, retention purge has **no schedule** (AI-2.1 recorded these as production blockers; unchanged). OWNER_INPUT_REQUIRED: AI2-D1..D7 (aliases, attributes, returns, delivery, support hours, order details, anonymous rollout and budget) and Phase 9 owner decisions 1-22 (e.g. #11 human handoff for AI, #12 topology and shared rate-limit store, #13 Paymob sandbox, #21 backups). AI-2.2: DEFERRED / OWNER_INPUT_REQUIRED.
4. Payments: cash on delivery only; Paymob never run. Maps: fallback only. Both NOT_TESTED.
5. `npm audit`: 4 high + 4 moderate, dev/CLI chain only, unchanged from Phase 9.
6. The 4F base ZIP was never supplied (base evidenced, not hash-verified).
7. Admin not-found pages return 200 (inherited); the seed is small; Chromium-only QA; console noise on plain http for signed-out visitors.
8. `LOCAL_VERIFICATION_GUIDE.md` (from Phase 9) is partly stale (test counts); `LOCAL_PREVIEW_GUIDE.md` is the guide for this preview.
9. Persistent AI product cards, personalization, subscriptions/billing, advanced admin AI and extra automation tools: COMING_SOON (not built).

## 13. Environment requirements

Node 20.9-24 (tested 22.23), npm, PostgreSQL 14+ (tested 16.15), Chromium-class browser. Variables: see `.env.example` (header explains the preview minimum): `DATABASE_URL`, `AUTH_SECRET`, `AUTH_TRUST_HOST=true`, `NEXT_PUBLIC_APP_URL` (public HTTPS URL for the production build), `SEED_PASSWORD`; all `NEXORA_AI_*` flags off for the presentation build. No Paymob/Maps/Cloudinary keys needed. The authoring sandbox additionally needed `npm ci --ignore-scripts` plus `PRISMA_SCHEMA_ENGINE_BINARY=/bin/true npx prisma generate`; a normal machine does not.

## 14. Local setup instructions

See `LOCAL_PREVIEW_GUIDE.md` (Mode A presentation build; Mode B AI demo mode; safety rules; reset). Short form:
`cp .env.example .env` -> edit -> `npm ci` -> `npx prisma migrate deploy` -> `npm run seed` -> `npm run build` -> `npm run start`. Demo accounts `admin@example.com` and `john@example.com` (password = `SEED_PASSWORD`).

## 15. Competition presentation recommendations

* Run **Mode A** (production build) behind the TLS proxy for a console-clean, production-faithful demo; keep AI flags off.
* Tour: storefront (EN, then switch to Arabic/RTL) -> product -> cart -> COD checkout as the customer -> customer support request -> admin dashboard, orders, inventory, payments/reconciliation -> **admin support inbox answering that request** -> notifications -> **Nexora Intelligence** pages (say plainly what works and what is Coming Soon).
* Show the AI chat only in a separate **Mode B** window, state that replies come from a deterministic test provider, and do not expose it beyond the room.
* Be upfront about limits (sections 6 and 12): official migration engine not run in the build sandbox, no real provider, anonymous abuse protection not production-grade, COD only. Honest scoping is stronger than a claim that cannot be checked.
* Seed an order or two beforehand so the admin dashboard and notifications are not empty.
* Do not describe the preview as production-ready.
