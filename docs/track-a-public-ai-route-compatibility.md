# Track A compatibility patch: public Customer AI routes

Status: path policy only. Built on `Nexora_PHASE6_1_checkpoint.zip` (SHA-256
`4dc1b51775ad9eb72f024acec5d71fcc8ae07627dd85b2cb2e8f273ee7fa93fb`), branch `track-a/public-ai-route-compatibility`.

**This patch does not make anonymous AI work.** It removes one incorrect obstacle (a sign-in redirect) for three exact paths. The
page and the API handlers belong to Track B and are not in this repository, so on this baseline the three paths have nothing behind
them. End-to-end anonymous AI is **unverified** until Track A and Track B are integrated and tested together.

## 1. What changed

`isPublicStorefrontPath()` in `lib/auth-utils.ts` now returns `true` for exactly:

| Path | Kind |
| --- | --- |
| `/assistant` | page |
| `/api/ai/public/chat` | API |
| `/api/ai/public/session` | API |

Each is a plain string comparison, the same convention as `/api/locale` and `/api/search`. `proxy.ts` is unchanged: it already
lets public paths through and redirects every other signed-out request to `/auth/signin`.

## 2. Why these three are public

The independently developed Track B AI-2 Customer Intelligence assistant serves anonymous visitors. It needs a page to talk in and
two endpoints: one that issues or refreshes the server-side anonymous session, and one that carries a chat turn. Without the
exemption the proxy redirects a signed-out visitor to sign-in before any handler runs, so the anonymous experience cannot start.

## 3. Why everything else stays protected

Exact matching means these stay behind sign-in (each is asserted in `tests/public-ai-routes.test.ts`, both on the path policy and
on the real `proxy.ts`):

- `/assistant-admin`, `/assistant/private`, `/assistant/`, `/assistants`, `/Assistant`;
- `/api/ai`, `/api/ai/public`, `/api/ai/private/chat`, `/api/ai/admin`, and any other `/api/ai/*` route;
- `/api/ai/public/chat/extra`, `/api/ai/public/session/extra`, and trailing-slash, case and look-alike variants;
- `/checkout`, `/order/:id`, `/account/*`, `/admin/*`, `/api/admin/*`, `/api/support/*`.

Future AI endpoints (tools, admin features, history, anything personal) are therefore protected by default. Adding one to the
public list needs its own reviewed change.

The Paymob webhook exception (`isPublicWebhookPath`, exactly `/api/payments/paymob/webhook`) is untouched, and none of the three AI
paths is a webhook path.

A differential check of the old and new `isPublicStorefrontPath()` over 1,274,842 generated paths (up to four segments, including
trailing slashes, case variants, encoded slashes and every neighbouring prefix named above) found exactly three differences: the three
approved paths.

## 4. Feature flags and controls stay with Track B

The allow-list is not an enablement switch. It decides only whether the **proxy** asks for a session. Track B AI-2 is disabled by
default, and its public handlers must themselves enforce, on every request:

- the AI feature flags (a disabled feature must refuse, whatever the path policy says);
- server-side anonymous identity (never a client-supplied identity);
- anonymous usage quotas and the existing rate limits;
- request validation;
- same-origin checks;
- tool authorization (an anonymous caller gets only the public tool set);
- output validation.

Nothing in Track A bypasses or duplicates these. While the handlers are absent, the three paths are ordinary unmatched routes and
answer as not found.

## 5. Dependency on Track B

- Requires the Track B AI-2 checkpoint (page `/assistant`, handlers under `/api/ai/public/`) to be integrated. It was not merged,
  copied or imported here, and no Track B file was changed.
- On integration, run a signed-out end-to-end check: the page loads, a session is issued, a chat turn works with the flags on and is
  refused with the flags off, quotas and origin checks hold, and the neighbouring paths in section 3 still redirect to sign-in.
- Phase 7 (notifications) and Phase 8 (support) are not affected.

## 6. Tests and their limits

`tests/public-ai-routes.test.ts`:

- the path policy: the three allowed paths, 24 near-miss AI paths, 14 protected account/admin/payment paths, 14 unchanged storefront
  paths, and the webhook exception;
- the real `proxy.ts` default export called with signed-out requests (`NextRequest`), checking for a pass-through versus a redirect
  to `/auth/signin`, the intact `callbackUrl`, POST requests to the two API paths, the webhook, and that the security headers are still
  applied. Only the framework boundary `server-only` is stubbed.

Limits: the proxy tests call the exported function directly. They do not start a Next.js server, use a browser, or send a real
session cookie (signed-in behaviour is unchanged by construction: the policy is consulted only for signed-out requests). They do not
test Track B handlers.
