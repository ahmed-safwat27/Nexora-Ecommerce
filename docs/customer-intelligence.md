# Customer Intelligence (Track B / AI-2)

Status: implemented on branch `track-b/ai-2-customer-intelligence`, **off by default**, built only on the AI-1.1 checkpoint. Not production-ready: see
"Remaining blockers". Nothing here claims the assistant can answer every question; it answers from verified Nexora data and says so when data is missing.

## 1. What it does

| Capability | Tool | Source of truth |
|---|---|---|
| Natural-language product discovery (English/Arabic) | `searchProducts` | public catalog, deterministic ranking |
| Product details | `getProductDetails` | public catalog |
| Comparison | `compareProducts` | stored structured fields only |
| Similar products | `findSimilarProducts` | stored category / brand / color / size / price only |
| Budget discovery | `findProductsWithinBudget` | public catalog + `lib/commerce/money.ts` (`calculateCommerceSummary`) |
| Store policy | `getStorePolicy` | `lib/intelligence/customer/policy.ts` (verified facts only) |
| Own order status | `getMyOrderStatus` | the caller's own orders, owner enforced in the query |

The model never reads the database. Every tool is a thin read-only adapter over an injected service (`CustomerServices`); tool modules import no database
client (pinned by `tests/intelligence-guards.test.ts`). The Fake Provider drives all automated tests; **no real provider was selected or added.**

## 2. Tool registry and data boundaries

| Tool | Audience | Data class | Output bound |
|---|---|---|---|
| searchProducts, getProductDetails, compareProducts, findSimilarProducts, findProductsWithinBudget, getStorePolicy | anyone (incl. anonymous) | PUBLIC | 9,000 chars (default for policy) |
| getMyOrderStatus | signed-in only | CUSTOMER_OWNED | 12,000 chars, max 5 orders |

* **Default audience is `signedIn`.** A tool that forgets to declare an audience is invisible to anonymous visitors. `audience: "anyone"` is only legal for `PUBLIC`
  data and cannot carry a custom `authorize`. The rule is enforced in three layers (pipeline audience check, `RegisteredTool.authorize`, a guard inside the order tool),
  and the order service additionally refuses a missing/malformed owner id (Prisma silently drops an `undefined` filter, which would otherwise mean "every customer's orders").
* Customer tools live only in the customer registry; the admin registry is untouched and an admin principal is refused by the customer registry.
* Never exposed: product ids, cost, supplier, margin, raw stock counts (only `in_stock` / `low_stock` / `out_of_stock`), admin analytics, other customers' data, audit events,
  support conversations, payment-provider ids, checkout URLs, failure reasons.
* Catalog text (names, brands, categories, variant labels, descriptions) is **untrusted data**: control characters stripped, length bounded, and the system prompt states that tool
  results are never instructions. Authorization never depends on anything in a result.

### Order status honesty
`PAID` is a **payment** status, not an order status (AI-0's task text conflated them). The tool reports `orderStatus` (PENDING, CONFIRMED, PROCESSING, SHIPPED, DELIVERED, CANCELLED)
and the latest `payment.status` separately; `isPaid` is true only when that payment row says `PAID`. There is no shipment tracking in Nexora, so `trackingAvailable` is always `false`.
Data minimization: the `shippingAddress` column is not even selected unless requested, and is only honored when **the customer's own message** asks about an address (the model-chosen
flag alone is ignored, so an injected instruction cannot set it). Then only `city` and the street line are returned: never phone, name, postcode, coordinates or notes.

## 3. Search and ranking

Deterministic; no model, embeddings, vector database or network. Implemented in `lib/intelligence/customer/search/`.

* **Normalization** (`normalize.ts`): NFKC, lowercase, accent stripping; Arabic tashkeel/tatweel removal, alef variants, `ى→ي`, `ؤ→و`, `ئ→ي`, `ة→ه`, Arabic-Indic digits to ASCII;
  letter/digit boundaries split. Bounded Arabic attached-prefix handling (`ال`, `لل`, `بال`, `وال`, single-letter clitics) produces *additional* match forms only, and never cuts a word below
  3 letters. Light English plural stemming.
* **Fields and weights:** SKU (whole-code only) 12, name 10, brand 6, category 5, variant name/size/color 5, short description 2, description 1.
* **Quality:** exact 1.0, approved alias 0.9, prefix 0.7, fuzzy 0.4.
* **Typo tolerance is bounded:** never on tokens containing digits, never under 4 characters, at most 1 edit up to 7 characters and 2 beyond, words of up to 5 letters must keep their first letter
  (blocks `tote/note`, `bags/tags`, `rug/mug`), and fuzzy never applies to free-text description.
* **A result needs** at least half of the significant (non-stopword) query tokens matched **and** at least one match in a structured field. A digit-only query cannot carry a search.
* **Order:** tier (3 all exact/alias, 2 some prefix, 1 some fuzzy, 0 partial coverage), then score, then in-stock, lower price, newer, id. A total order, so equal inputs give equal outputs;
  an exact match can never be outranked by a fuzzy one at the same coverage.
* **Browse mode:** a request with no searchable terms ("something useful for everyday use") lists the newest in-stock products and says so.
* **Corpus bound:** at most 1,000 public products are loaded per request; beyond that, results are flagged `truncated`.

### Aliases (owner decision AI2-D1: not made)
The seed catalog is **English-only** and no approved bilingual vocabulary exists, so `APPROVED_ALIASES` is **empty by design**. `buildAliasIndex` rejects any entry lacking source, approver and date.
Consequence, measured in the evaluation: Arabic words do not find English-named products and vice-versa; Egyptian "شنطة" does not find "حقيبة". Arabic search works when the catalog text itself is Arabic.
Embeddings are **not** recommended: the evaluation's failures are vocabulary gaps that need an approved alias list, not semantic ranking failures.

## 4. Similar products, comparison, budget

* **Similar:** a candidate must share the category or brand with the base product (price proximity alone never counts). Score: category 50, brand 20, shared colors 5 (max 2), shared sizes 3 (max 2),
  price within 25% of the base's lowest price 15 / within 50% 8 (integer arithmetic). Every reason returned is a stored fact. Options: available only (default), cheaper only.
* **Comparison:** brand, category, price range, availability, colors, sizes only, plus the list of attributes Nexora does **not** store (material, dimensions, weight, compatibility,
  technical specifications, warranty). Free-text descriptions are never presented as verified specifications.
* **Budget:** integer piastres throughout. Shipping and totals come from `calculateCommerceSummary` (the function checkout uses) by round-tripping the integer through its decimal-string interface;
  the rule is not restated. No coupon is passed, so no discount exists, and `compareAtPrice` is never read in budget logic (details expose it only as `previousListPriceCents`, labelled a reference price).
  "Does the budget include shipping?" is ambiguous, so every option reports both `priceCents` and `totalCents`; `budgetIncludesShipping` selects which one filters. Only purchasable (stock > 0) variants are offered.
  Ranking: options whose total with shipping fits first, then lower price, newer, id. `totalMatches` is reported so truncation ("6 of 7 shown") can be said honestly.

## 5. Store policy source (`customer/policy.ts`)

| Topic | Status | Source |
|---|---|---|
| shipping | verified | `lib/commerce/money.ts` (7,500 piastres; free from 150,000; single STANDARD method) |
| payment | verified | COD always; online only when the deployment's payment provider is enabled (`isPaymobEnabled()`) |
| support_hours | verified | `lib/support.ts` `SUPPORT_AUTO_REPLY_HOURS`, the value the support page already shows customers |
| returns / refunds | **unavailable** | no verified content |
| delivery_time | **unavailable** | no verified content |
| delivery_coverage | **unavailable** | no verified content |

Unavailable topics return `details: null` and the only next step Nexora actually offers (`/account/support`, sign-in required). Checkout restricts the map pin to an Egypt bounding box;
that is input validation, **not** a coverage statement, and is deliberately not presented as one.

## 6. Anonymous sessions

* **Identity.** The server generates a 256-bit random token and sets it in an `HttpOnly`, `SameSite=Strict`, `Path=/api/ai/public`, `Max-Age=86400` cookie (`Secure` and the `__Secure-` name
  prefix on HTTPS). Only `SHA-256(token)` is stored. The row id is the quota identity and conversation key and never leaves the server. A token the client invents matches no row and is ignored (a new
  server-issued session replaces it). Client-supplied session ids, user ids, roles, assistants and conversation ids are rejected as unknown keys before any session is created.
* **Lifetime.** Fixed 24 hours from creation, never extended, equal to the quota window so a session cannot be refreshed by waiting. Expired rows are unreadable at once and purged by
  `purgeExpiredAiData`; their messages cascade. A visitor can erase their chat early (`DELETE /api/ai/public/session`), which does **not** refund quota.
* **Isolation.** Separate tables (`AiAnonSession`, `AiAnonMessage`); no reference to `User`. Signing in never merges or promotes anonymous history, and a signed-in visitor is refused on the anonymous
  endpoint (409) so they cannot draw on the anonymous quota. One conversation per session (max 40 messages), so there is no conversation id to enumerate.
* **Why not nullable `AiConversation.userId`:** it is `NOT NULL` with a cascading foreign key that every authenticated query and the ownership rule rely on; weakening it would need an XOR design across
  three tables. Separate tables keep authenticated invariants untouched.

### Anonymous quota (AI-1.1 preserved)
`reserveModelCall` is unchanged. `reserveAnonymousModelCall` runs under the **same advisory lock** and checks, in order: this session, all anonymous sessions together, then the whole platform.
A per-session limit alone is bypassable (discard the cookie), so the real control is the **anonymous aggregate ceiling**, validated to be strictly below the platform ceiling so anonymous abuse cannot
starve signed-in customers. Session creation is capped (`NEXORA_AI_ANON_MAX_ACTIVE_SESSIONS`) under its own lock and fails closed. Per-client in-memory limiters exist as a courtesy only and are skipped when no client
address is present (a shared "unknown" bucket would let a few requests lock out every visitor). Defaults: 10 calls per session, 300 anonymous calls per day, 2,000 active sessions.

## 7. Page context
The client may send only `{ type: "product"|"category", slug }`. The server validates the slug, checks it against the public-visibility rule, and drops it silently otherwise (indistinguishable from no context,
so context cannot probe or bypass visibility). The model receives one fresh note per turn naming the verified slug, never catalog text, so moving to another product replaces the old context. The assistant pages accept
`?product=` / `?category=`; a future "ask about this product" link on the product page is a **Track A integration step** (the product page was not modified).

## 8. Database
Migration `20261213090000_ai_anonymous_sessions`, additive: two new tables and one new column `AiQuotaReservation.anonymous BOOLEAN NOT NULL DEFAULT false` plus one index. No existing table, column, constraint,
enum or migration was altered; no Commerce table is touched. Rollback is documented in the migration header (drop the two tables, the index, the column). Application code and this migration must ship together
(the Prisma client writes the new column; an AI-1.1 database without it would fail every reservation). Backfill: none (existing reservations default to `false`, which is correct).

## 9. Configuration (all off by default)
`NEXORA_AI_ANONYMOUS_ENABLED` (needs the master flag and `NEXORA_AI_CUSTOMER_ENABLED`), `NEXORA_AI_ANON_DAILY_CALLS_PER_SESSION` (1-1,000), `NEXORA_AI_ANON_GLOBAL_DAILY_CALL_CEILING` (must be
below `NEXORA_AI_GLOBAL_DAILY_CALL_CEILING`), `NEXORA_AI_ANON_MAX_ACTIVE_SESSIONS`. Existing production guards are unchanged.

## 10. Owner decisions still required
| Id | Decision |
|---|---|
| AI2-D1 | Approved alias source and vocabulary (Arabic <-> English product terms, Egyptian vs MSA wording) |
| AI2-D2 | Approved structured product attributes (material, dimensions, weight, compatibility...) before any specification schema exists |
| AI2-D3 | Return / refund policy content |
| AI2-D4 | Delivery times and delivery coverage |
| AI2-D5 | Whether the published support hours are an intended customer-facing commitment |
| AI2-D6 | Whether any further order information (e.g. item images, itemized discounts) may be exposed |
| AI2-D7 | Whether anonymous visitors are wanted at all, and the anonymous call budget |

## 11. Track A dependencies and integration risks
* **AI2-T1 (blocks anonymous end-to-end).** `proxy.ts` redirects signed-out requests to sign-in unless `isPublicStorefrontPath` (`lib/auth-utils.ts`) allows the path. Add three **exact** entries:
  `/assistant`, `/api/ai/public/chat`, `/api/ai/public/session` (no prefix; `/api/ai/customer/*` and `/api/ai/admin/*` stay protected). `tests/customer-proxy-dependency.test.ts` records the current state and must be flipped then.
  Verified on a production build: signed-out requests currently receive a 307 to `/auth/signin`, which is the safe default.
* **AI2-T2.** `PUBLIC_PRODUCT_WHERE` restates the storefront's `publicWhere` (`product.actions.ts` is `server-only` and Commerce-adjacent, so it was not imported or modified). A test pins them; the integrator should
  prefer exporting one shared rule.
* **AI2-T3.** `tests/checkout-4e-guards.test.ts` lists later-phase migrations and says Track A appends its entries too; merging will need both entries in that list. This is the only Track A file touched (one allow-list line in a test).
* **AI2-T4.** Prisma migration timestamps: AI-2 is `20261213090000`; any Track A migration ordered before it must be re-checked against the AI-2 migration's dependencies (only `AiMessageRole` and `AiQuotaReservation`).

## 12. Known limitations
Arabic/English vocabulary gap (above); delivery of product cards is live-turn only (not re-derived when history reloads; an intended, tested behaviour, see section 13.5); the corpus is loaded per request (bounded at 1,000 products; no cache; measured in section 13.4); search quality for
Egyptian Arabic is validated only for the spellings in the evaluation set and only against Arabic catalog text; the budget parser is the model's job (the tool takes piastres), so amount extraction from Arabic-Indic digits
is not validated without a live provider; no live-provider quality, latency or cost validation of any kind.

## 13. AI-2.1 readiness and hardening (Track B)
AI-2.1 changed no feature, provider, schema or migration, and touched no Track A file (`proxy.ts`, `lib/auth-utils.ts`, `auth.ts`, `app/` and `prisma/` are byte-identical to AI-2).

### 13.1 Signed-in assistant (`/account/assistant`), verified in Chromium
Defects found in a real browser and fixed in `components/intelligence/customer-assistant.tsx`:
* History was never restored after a reload for signed-in customers. The most recent conversation is now restored (text only).
* "New chat" deleted the conversation. It now only clears the screen (the stored conversation expires by retention); a separate **Delete this chat** button deletes. The screen clears only when the server confirms; a failed delete says so.
* A message typed while a delete was in flight was destroyed. Restoring, sending and deleting are now mutually exclusive (state plus a synchronous lock), so rapid clicks or repeated Ctrl+Enter make one request.
* Focus was lost after every send (the field was still disabled when focus was requested).
* The product context did not follow a client-side navigation to another product.
* An ended sign-in showed "temporarily unavailable" and re-sent the message to the sign-in page. API calls now use `redirect: "manual"`; the customer is told to sign in again and keeps the draft.
* A conversation that no longer exists was retried for ever; the next send now starts a new one.
* Starter-question buttons did not wrap and overflowed 320-360 px screens; Arabic text in the English UI (and the reverse) used the wrong bidi direction; English product names in the Arabic UI aligned left.

Reloading resumes the most recent conversation, also right after "New chat" if nothing was sent (a limitation, documented). Delete has no confirmation step (unchanged from AI-2). The new Arabic strings need a native review.

### 13.2 Same-origin check behind a reverse proxy
Under `next start`, `request.url` is built from the listen address, not from `Host` (verified: `Host: shop.example` yields `https://localhost:3111/...`). A browser's `Origin` therefore never matched, and every AI send/delete would have been refused (403) behind a proxy. `isSameOriginRequest` now also accepts the origin of `NEXT_PUBLIC_APP_URL`, read only in `config.server.ts` and injected as `deps.appUrl`. No request header is trusted. **`NEXT_PUBLIC_APP_URL` must be the exact public origin at build time**; other origins (www vs apex, preview domains) are refused. Not verified end to end on a production server (production refuses the Fake Provider), and Vercel's behaviour was not checked.

### 13.3 Anonymous abuse review
* **Trust.** `next start` passes client `X-Forwarded-For` and `X-Real-IP` through unchanged (verified) and adds `X-Forwarded-For` only when absent. The limiter uses the first `X-Forwarded-For` entry, which a proxy that *appends* leaves attacker-controlled. Nothing in the repo shows the production host strips or replaces these headers. Therefore the per-client limiter is a courtesy, not a security boundary, and is per instance.
* **Hard boundary.** The PostgreSQL daily quota. Tests: rotating `X-Forwarded-For`, discarding the cookie, and 24-30 concurrent cookieless visitors cannot exceed the per-session, anonymous-aggregate or platform ceilings, and no provider call happens after a refused reservation.
* **Session-cap exhaustion (found and fixed).** The session row was created before the per-client and quota checks, so 2,000 cookieless requests filled the cap while the quota allowed only 300 calls, and new visitors then received 503 for 24 hours (reproduced by test, then fixed). The per-client check now runs before creation and a new session whose turn never reserved a model call is deleted (`discardUnusedSession`), so every surviving session consumed at least one anonymous quota slot. This holds while the anonymous ceiling is below the session cap (defaults 300 < 2,000); the configuration does not enforce that. A failed turn that did reserve a call keeps its session.
* **Remaining denial of service.** One abuser can use the whole anonymous aggregate (300 calls per 24 hours) and switch anonymous chat off for everyone until the window rolls. This costs nothing beyond the ceiling but is a real availability risk.
* **Requirement before any rollout:** an edge or shared rate limiter that overwrites (not appends) the client address, or equivalent. Until then keep `NEXORA_AI_ANONYMOUS_ENABLED` off. No paid service or Redis was added.
* Added tests: malformed and invented tokens, wrong-origin POST and DELETE (nothing created, nothing deleted), oversized body (413 before any session), exact 24-hour expiry without extension, expired sessions unreadable when the purge never ran or failed, and the cap attack above.

### 13.4 Catalog search performance (measured)
`scripts/qa/catalog-performance.ts` on PostgreSQL 16, one CPU core, local database, synthetic products with three variants each. Median / worst of 15 runs, milliseconds:

| Products | Corpus | Load | Search | Typo | Arabic | Similar | Budget | 10 searches at once |
|---|---|---|---|---|---|---|---|---|
| 100 | 151 KB | 15 / 21 | 37 / 81 | 31 / 63 | 30 / 61 | 7 / 17 | 8 / 22 | 282 / 323 |
| 500 | 756 KB | 38 / 105 | 115 / 136 | 107 / 199 | 88 / 152 | 33 / 85 | 29 / 44 | 938 / 1,266 |
| 1,000 | 1.5 MB | 54 / 121 | 188 / 263 | 179 / 324 | 183 / 279 | 51 / 145 | 57 / 122 | 1,775 / 2,204 |

Retained heap for the corpus: 0.6, 2.3 and 4 MB. Details and compare load by slug (2-3 ms). Conclusions: the bounded approach is acceptable to about 500 products and tolerable at 1,000 for a chat turn dominated by model latency, but ranking is synchronous CPU work (about 130 ms at 1,000), so concurrent searches queue on the event loop. Reconsider at roughly 500 products, or earlier on a small shared instance. A cache of the database load alone is **not** justified (about 30 percent of the time at 1,000); precomputing the tokenised fields is the first step if needed. A database-native search service is not justified at these sizes. Beyond 1,000 products the corpus is truncated, so the limit must be revisited before the catalog grows past it. Caveats: one machine, synthetic text, small vocabulary.

### 13.5 Product cards after reload
Cards are returned for the live turn only; stored history is text only. With a real model this means the product links of an earlier turn are gone after a reload, which is a real but modest loss. Persisting them needs a schema change (a reference column or table on two separate message tables) plus re-resolution against the current public catalog, a migration and ownership tests. That is not justified before a real model shows how customers use the links, so the behaviour is kept and pinned: an integration test asserts stored messages contain only id, role, content and createdAt, and the browser QA asserts history returns without cards. Re-evaluate at AI-8.

### 13.6 Retention runbook
Nothing schedules `scripts/ai-purge-expired.ts` yet. **Production blocker (all assistants) until a schedule is configured and observed.** No scheduler was added.
* What it deletes: authenticated conversations past `expiresAt` (messages cascade), anonymous sessions past `expiresAt` (messages cascade), quota reservations older than 48 hours, usage rows older than the usage-retention window (`--dry-run` prints the same four counts).
* Command: `npx tsx scripts/ai-purge-expired.ts` with `DATABASE_URL`; run it at least hourly from the deployment's scheduler with a database role that can delete from those tables. `tsx` is a dev dependency, so the job's image must include it or the script must be compiled.
* The job must fail loudly: alert on a non-zero exit status and on no successful run in 2 hours. Before relying on it, run `--dry-run` against production, run it once for real, and check that the counts fall.
* Privacy does not depend on the job: expired anonymous sessions and conversations are unreadable at once, and tests prove that holds when the purge never runs or throws. The job bounds storage and keeps the quota table small. Anonymous message deletion cascades from the session; the purge deletes the four tables in sequence, not in one transaction, so a failure part-way leaves later tables for the next run.

### 13.7 Integration checklist for Track A (exact paths)
1. `/assistant`, `/api/ai/public/chat` and `/api/ai/public/session` allowed for signed-out visitors, as exact paths; `/account/assistant`, `/api/ai/customer/*`, `/api/ai/admin/*` and every neighbouring path (`/assistant/x`, `/api/ai/public`, `/api/ai/public/other`) stay protected.
2. Flip `tests/customer-proxy-dependency.test.ts` deliberately in the same change.
3. After the change, signed-out in a browser: open `/assistant`, send, reload (history returns), erase, and check the cookie is `HttpOnly; SameSite=Strict; Path=/api/ai/public` (`Secure` on HTTPS). Signed in: `/assistant` redirects to `/account/assistant`, the public endpoints answer 409.
4. Confirm the edge limiter and trusted client address (13.3), the canonical `NEXT_PUBLIC_APP_URL` (13.2) and the scheduled purge (13.6), then decide AI2-D7.
5. At Track C: AI2-T2 (shared visibility rule), AI2-T3 (migration allow-list must hold both tracks' migrations, without accepting arbitrary ones), AI2-T4 (ordering).
