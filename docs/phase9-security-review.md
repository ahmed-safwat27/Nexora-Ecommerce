# Phase 9 security review (Nexora Track A, Phase 8 baseline `32798ee`)

Status vocabulary: **PASS**, **FAIL**, **BLOCKED**, **OWNER_INPUT_REQUIRED**, **NOT_TESTED**, **DEFERRED**.
Issue classes: CONFIRMED_DEFECT, FIXED_AND_TESTED, EXISTING_LIMITATION, OWNER_INPUT_REQUIRED, INFRASTRUCTURE_REQUIRED, BLOCKED, NOT_APPLICABLE.

This review was run against the actual Phase 8 source and a production build, over HTTPS, in real Chromium. Evidence scripts are in
`scripts/phase9-qa/`. Nothing here was inferred from earlier security reports.

## Summary of findings

| # | Finding | Class | Evidence |
|---|---|---|---|
| S1 | Four classes of CSP violation on **every** page (3 to 10 per load) | FIXED_AND_TESTED | §4; `tests/csp-phase9.test.ts`; 32-page sweep: 0 violations |
| S2 | Missing/foreign/random IDs and `redirect()` returned HTTP 200 because of a group-wide `loading.tsx` | FIXED_AND_TESTED | §5; `tests/http-status-phase9.test.ts`; live statuses |
| S3 | Anonymous callers of protected JSON APIs received an HTML 307 | FIXED_AND_TESTED | §6; `tests/api-auth-status-phase9.test.ts` (real proxy, real JWT) |
| S4 | Admin data in the RSC stream for non-admins (earlier finding) | **PASS** (re-tested; no defect) | §2; probe + positive control |
| S5 | Foreign vs random order/support IDs distinguishable? | **PASS** (indistinguishable) | §3; 25/25 identical outcomes each |
| S6 | All rate limiters are per-instance memory and fail open at 50,000 keys | EXISTING_LIMITATION / INFRASTRUCTURE_REQUIRED | §8 |
| S7 | `POST /api/locale` accepts a 2 MB JSON body (no size cap) | EXISTING_LIMITATION (low) | §7 |
| S8 | Admin image upload does not check `Origin` itself (relies on `SameSite=Lax`) | EXISTING_LIMITATION (low, defence in depth) | §7 |
| S9 | CSP `img-src` allows any `https:` host | EXISTING_LIMITATION / DEFERRED | §4.4 |
| S10 | Session lifetime is 30 days (Auth.js default) | OWNER_INPUT_REQUIRED (policy) | §7 |

No Critical or High application-security defect remained open after the fixes above. S1 to S3 were real, user-visible defects.

## 1. Method

Two customers (A = john, B = bella), one administrator, and one administrator who is **demoted while holding a live session**,
all synthetic. B owns an order with a unique secret marker, a support conversation, an admin reply and an address. Requests were
made as anonymous, customer A, demoted admin and admin, against a production build behind a TLS-terminating proxy that sets
`X-Forwarded-Proto: https` (so Secure cookies, HSTS and `upgrade-insecure-requests` behave as in production).

## 2. Authorization and the RSC stream (A1)

Next.js renders a layout and its page concurrently, so a layout-only role check is not a data boundary. Every admin page
authorizes itself before reading data (`tests/admin-guard.test.ts` pins this statically). Phase 9 re-tested it at runtime:

* 12 admin pages x (HTML + raw RSC flight payload `text/x-component`) x anonymous / customer / demoted admin = 72 requests.
* Markers for B's private data (`ZZMARKER`, `ZZSECRET…`, `ZZSUPPORT…`, `ZZADMINREPLY`, e-mails, phone) appeared **0** times.
* **Positive control:** the same markers appear in an administrator's RSC payload (33.7 KB and 31.6 KB), so the probe could see a leak.
* A demoted administrator with a still-valid session cookie received 404 and no data (role is re-read from the database).
* The first RSC probe returned 307 because Next.js requires a matching `_rsc` cache-busting value; the probe was corrected to follow
  that single canonical redirect before conclusions were drawn.

**PASS.** Status for non-admins on `/admin/*` is now a real **404** (see §5).

## 3. IDOR and data isolation (A2)

| Request as customer A | Result |
|---|---|
| B's order page / B's support thread | 404, no B data |
| Random well-formed UUID | 404 (same shape) |
| Malformed id (`not-a-uuid`, `..%2F..%2Fetc`) | 404 |
| A's own order / thread | 200 with content (25/25) |
| `GET /api/support/conversation/<B id>` (also `?afterSeq=0`) | 404 `Not found`, identical to a random UUID and to `not-a-uuid` |
| Admin APIs as customer A | 403 JSON, no data |

Foreign vs random IDs: 25 samples each, **identical** 404-fallback outcome, 0 secret hits. Byte lengths vary between *identical*
repeated requests because Suspense streaming shape is timing dependent (`<!--$?-->` vs `<!--$!-->`); that variance is not correlated with
resource existence. Notifications are scoped to the session user in the query (no id accepted from the client). Cart is keyed by the
session user or an opaque cart id.

**PASS** for orders, support conversations and admin pages. Addresses and notifications are covered by existing DB tests
(`checkout-addresses-db`, `notifications-phase7`), not re-probed through the browser this phase.

## 4. Content-Security-Policy (A4)

### 4.1 Reproduction
Production build, HTTPS, Chromium: **4 violations on `/auth/signin`, 10 on `/`**, identical classes on every page. (Over plain
`http://localhost` an additional `ERR_SSL_PROTOCOL_ERROR` appears because `upgrade-insecure-requests` upgrades redirected prefetches;
that is a test-rig artifact and is absent over HTTPS.)

### 4.2 Exact sources and fixes
| Directive | Exact origin | Cause | Fix |
|---|---|---|---|
| `script-src-elem` (inline) | next-themes theme-init `<script>` (the only one of 26 scripts without a nonce) | `ThemeProvider` rendered without `nonce` | pass the proxy's `x-nonce` (`app/layout.tsx`) |
| `style-src-elem` | runtime `<style>` created by next-themes `disableTransitionOnChange` | same missing nonce | same change |
| `script-src` (eval) | zod 4.6.7 `Function("")` probe, run when `z.object()` is **constructed**, caught harmlessly | JIT capability probe | `lib/zod.ts` sets `jitless` in the browser only; all 7 zod imports go through it |
| `style-src-attr` | `style="…"` attributes emitted by `next/image` (2 strings) plus the app's own `style={{objectFit}}` | framework + app | app string replaced by a last-wins class (`components/ui/image.tsx`); the 2 framework strings allowed by **hash** |

### 4.3 Resulting policy
`style-src-attr 'unsafe-hashes' 'sha256-zlqnbDt84zf1iSefLU/ImC54isoprH/MRiVZGskwexk=' 'sha256-ZDrxqUOB4m/L0JWL/+gS52g1CRH0l/qwMhjTw5Z/Fsc='`.
These are the SHA-256 of `color:transparent` and `position:absolute;height:100%;width:100%;left:0;top:0;right:0;bottom:0;color:transparent`
(Next's `get-img-props.js`). **No** `'unsafe-inline'`, **no** `'unsafe-eval'`, no wildcard was added; `style-src` and `script-src`
remain nonce-only (`script-src … 'strict-dynamic'`). Any other inline style attribute is still blocked.

**Result: 32 pages (anonymous, customer with item in cart, administrator, plus customer-requesting-admin) x production HTTPS: 0 CSP
violations, 0 page errors.** The only console lines are the browser's network log for intentional 404 responses.

### 4.4 Not verified, deliberately
* **Google Maps.** No API key was available, so the map picker was exercised only in its no-key fallback. The Maps hosts allowed by
  the CSP were not exercised against live Maps. `img-src https:` was therefore **not** narrowed: doing so without a live Maps run could
  break map tiles. Status: **BLOCKED (no key)**; narrowing is DEFERRED until it can be tested.
* If a future Next.js upgrade changes the `next/image` inline style strings, `tests/csp-phase9.test.ts` pins the hashes and the
  browser sweep (`scripts/phase9-qa/sweep.mjs`) will show the new violation.

### 4.5 Other headers (production, over HTTPS) — **PASS**
`Strict-Transport-Security: max-age=63072000; includeSubDomains; preload`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`
plus CSP `frame-ancestors 'none'`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(),
geolocation=()`, `Cross-Origin-Opener-Policy: same-origin`, `X-Powered-By` removed. HSTS `preload` is a commitment: only submit the
domain to the preload list once every subdomain is permanently HTTPS (OWNER decision).

## 5. HTTP status correctness (B1)

Root cause: `app/(root)/loading.tsx` is a Suspense boundary around the whole `(root)` group. Next.js can only send a 404 or a redirect
status if `notFound()`/`redirect()` runs **before** the first byte is flushed; with the boundary the 200 shell streams first, so missing
products, foreign orders, support threads and every auth `redirect()` returned **200** (plus a meta refresh for redirects). The project
already enforced this principle for catalog routes (`tests/catalog-redirects.test.ts`).

Fix: removed `app/(root)/loading.tsx` and `app/(root)/product/[slug]/loading.tsx`. Live result (production build):

| Request | Before | After |
|---|---|---|
| `/product/does-not-exist`, `/categories/nope` | 200 | **404** |
| foreign / random / malformed order and support id (signed in) | 200 | **404** (identical for foreign and random) |
| `/admin`, `/admin/*` as a customer | 200 | **404** |
| own order / own thread | 200 | 200 |

Guard: `tests/http-status-phase9.test.ts` fails if any `loading.tsx` exists in the directory or an ancestor of a page that calls
`notFound()`/`redirect()` (19 checks, derived by scanning the source tree).

Trade-off, stated plainly: those routes no longer show the generic skeleton during client navigation; they render once data is ready.
Admin routes keep their own `loading.tsx` skeletons (the admin layout gate runs outside them, so non-admins still get 404). **Residual:**
an administrator opening a missing admin *detail* id still receives HTTP 200 with a not-found view (admin-only, `noindex`): EXISTING_LIMITATION (low).

## 6. API authentication status (B2)

`proxy.ts` redirected every unauthenticated non-public request to `/auth/signin` (307), including `/api/*`. It now returns
`401 application/json {"error":"UNAUTHENTICATED"}` with `Cache-Control: no-store` and the full security header set for `/api/*`.
Pages keep the sign-in redirect with a validated `callbackUrl`. The body matches the notification routes' own 401.

Verified live and in `tests/api-auth-status-phase9.test.ts`, which drives the **real** proxy with a genuine Auth.js JWT:
17 protected API paths x 5 methods = 401; page navigations still redirect with `callbackUrl`; a signed-in customer passes through; a token
signed with another secret is treated as anonymous (401); public paths (`/api/search`, `/api/locale`, `/api/auth/*`), the Paymob webhook and the
three exact public AI paths are unchanged. `/api/ai`, `/api/ai/public`, `/api/ai/public/chat/extra`, `/api/ai/public/session/extra`, `/assistant/x`
remain protected. Route-level role checks (403 for non-admins) are unchanged defence in depth.

## 7. Request security (A3)

| Control | Result |
|---|---|
| Session/CSRF cookies | `__Secure-authjs.session-token` / `__Host-authjs.csrf-token`: HttpOnly, Secure, SameSite=Lax. **PASS** |
| State-changing paths | All mutations are Server Actions (Next's built-in Origin/Host check). Only three non-GET handlers exist: admin image upload, `/api/locale`, Paymob webhook. |
| Open redirect via `callbackUrl` | `https://evil`, `//evil`, `/\evil`, `javascript:` all land on same-origin `/`. **PASS** |
| Upload route | customer 403; non-multipart 400. **PASS.** No own `Origin` check (S8): protected today by `SameSite=Lax` (cross-site POST carries no cookie). |
| Locale route | invalid locale 400; `text/plain` 415; 2 MB JSON accepted (S7: rate-limited per IP, trivially cheap; a `Content-Length` cap is a safe future hardening). |
| Paymob webhook | integrity, HMAC, content-type, size and amount/currency checks are covered by existing DB/unit tests (see `docs/phase9-operational-readiness.md` §4). In this environment the route answers 503 because Paymob is not configured. |
| SQL injection | Prisma parameterization; raw SQL is limited to fixed statements. NOT separately fuzzed. |
| XSS | React escaping and a strict nonce CSP. `dangerouslySetInnerHTML` is not used anywhere in `app/`, `components/` or `lib/` (one comment states the rule). |
| SSRF | No server fetch to user-supplied URLs; Paymob base URL is configuration and must be HTTPS. |
| Session length (S10) | 30 days. Whether that is acceptable for an admin console is a policy decision. |
| Password hashing | `bcryptjs`, cost 12 (sign-up and dev seed); sign-in compares with bcrypt after the IP/e-mail rate limits. Rate limits: see §8. |

## 8. Rate limiting (Workstream G)

All Track A limiters (`lib/rate-limit.ts`) are a process-local `Map`: login per email and per IP, sign-up, search, locale, and the Support
create/message/read/admin limits. Findings:

1. **Per instance, not global.** On serverless or multiple containers the effective limit is N times higher. The README says "Vercel or a
   container" and `docs/release-checklist.md` already lists the topology as undecided, so a shared store is **INFRASTRUCTURE_REQUIRED /
   OWNER_INPUT_REQUIRED**, not implemented speculatively.
2. **Fails open above 50,000 keys** (by design, to bound memory). An attacker able to create 50,000 distinct keys inside the window (distinct
   e-mails, or spoofed IPs when `x-forwarded-for` is attacker-controlled) switches limiting off for everyone, including the per-e-mail login
   limit. Practical on a platform that does not overwrite `x-forwarded-for`; hard on one that does.
3. `getClientIp` trusts the first `x-forwarded-for` entry and falls back to the shared bucket `unknown`. Behind a proxy that does not set
   the header, all clients share one login bucket (availability risk). Behind one that appends, the header is spoofable.

**Recommendation (not implemented):** a PostgreSQL-backed limiter for credential and Support-creation paths, using one atomic
`INSERT … ON CONFLICT DO UPDATE … RETURNING` with the **database clock**, keys stored as `HMAC(AUTH_SECRET, namespace:key)` (no raw IP/e-mail at rest),
opportunistic bounded purge, **fail closed** for login/sign-up/Support-create (they need the database anyway), in-memory kept for cheap public
reads. It needs a new additive migration and a concurrency test across separate pools. It was not built because it would add a migration and a
fail-closed login path for a topology nobody has chosen. The independent AI-2.2 limiter was not touched.

## 9. Notification transactionality (F1)

Notifications are in-app rows in the **same** PostgreSQL database, written inside the business transaction with
`UNIQUE(userId, dedupeKey)` + `ON CONFLICT DO NOTHING` plus conflict detection. Payloads are `z.strictObject`
(`{category,isNew}`, `{}`, `{status}`): message content cannot enter a notification. There is no external delivery to retry, so an outbox adds a
failure mode without removing one; atomic in-transaction writes are the correct guarantee. **No change.** Revisit only if e-mail/SMS/push
channels are added (OWNER decision), at which point an outbox with stable event ids and bounded retry becomes justified.
