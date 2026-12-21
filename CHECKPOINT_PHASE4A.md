# Phase 4A checkpoint - Google Maps platform, loader reliability, CSP

Base: `Nexora_PHASE3E_checkpoint.zip` (unchanged and preserved). Source of truth:
"Nexora Phase 4 Audit - Checkout, Google Maps & Address Management".

## Modified / added files

Modified: `lib/hooks/use-google-maps-loader.ts` (rewritten), `components/checkout/location-picker.tsx`,
`lib/security-headers.ts`, `lib/i18n-dictionaries/en.ts`, `lib/i18n-dictionaries/ar.ts`,
`.env.example` (comment only), `LOCAL_VERIFICATION_GUIDE.md` (pointer), `tests/security-headers.test.ts`.

Added: `lib/maps/google-maps-loader.ts`, `docs/google-maps-setup.md`,
`tests/google-maps-loader.test.ts`, `tests/maps-fallback.test.ts`, this file.

Not touched (verified by diff against Phase 3E): order/pricing/stock/coupon/idempotency/COD code
(`lib/actions/order.actions.ts`, `lib/commerce/*`), `lib/validators.ts`, `components/checkout/checkout-form.tsx`,
`app/(root)/checkout/page.tsx`, `proxy.ts`, `next.config.ts`, `types/google-maps.d.ts`, `prisma/**`, payments, admin.

## What changed

1. Loader: callback + Dynamic Library Import instead of waiting for script `onload` under `loading=async`.
   Ready only after `importLibrary("maps"|"geocoding")` and `Map/Marker/Geocoder` exist. Shared Promise,
   no duplicate injection, typed failures (`missing-key`, `script-error`, `timeout`, `auth-failure`,
   `init-failure`), retry for transient failures, sticky `gm_authFailure` handling, nonce propagated to the
   injected script, `region=EG` and `language=en|ar`. No new dependency.
2. Picker: SDK construction wrapped in `try/catch` (state, not exception), reason-specific localized message,
   retry button for retryable reasons, async callbacks ignored after unmount/close.
3. CSP: `style-src +https://fonts.googleapis.com`, `font-src +https://fonts.gstatic.com`, `worker-src blob:`.
   Rationale and the list of things deliberately not added are in `docs/google-maps-setup.md`.
4. Geolocation: still `geolocation=()`. The picker has no current-location feature.
5. Docs: key model (browser key vs. private server key), Google Cloud checklist, origins, quotas.

## Verification (exact)

| Check | Result |
|---|---|
| `npx tsc --noEmit` | exit 0 |
| `npx eslint` | exit 0, no warnings |
| `npm test` (with `DATABASE_URL` and `SEED_PASSWORD` set to dummy values) | 434 tests, 428 pass, 0 fail, 6 skipped |
| `npm test` without those variables | 1 failure: `tests/seed-admin.test.ts` needs them (also failed identically on the untouched Phase 3E baseline: 391 tests, 384 pass, 1 fail, 6 skipped) |
| New tests | `google-maps-loader.test.ts` (23), `maps-fallback.test.ts` (11), 8 added CSP tests |
| `next build` (placeholder env) | exit 0 |
| Production server header check | real `Content-Security-Policy` contained the new directives; `Permissions-Policy` kept `geolocation=()`; 24/25 scripts and the stylesheet `<link>` carried the nonce |

Skipped tests are the pre-existing HTTP/DB integration tests that need a running server or `TEST_DATABASE_URL`.

## NOT verified (honest limits)

- No browser and no Google API key were available. The map has NOT been visually tested, and real Google
  behavior (callback timing, CSP violations, `gm_authFailure`, tiles, fonts, workers) is unconfirmed.
  The loader is proven against fakes of Google's documented contract only.
- CSP Report-Only investigation was not possible without a browser. The allowances come from Google's CSP
  guide; whether Nexora's integration also needs `frame-src` or script allowances is unknown until a browser run.
- Picker behavior is covered by server rendering plus source-level guards; there is no DOM/browser test harness
  and none was added (no new dependencies).

## Remaining blockers / follow-ups

- One real-browser pass with a restricted test key (procedure: `docs/google-maps-setup.md` section 4).
- Phase 4B items remain open and untouched: map rebuilt on every state change, pin/address sync, forward/reverse
  geocoding behavior, silent drop of invalid coordinates, keyboard accessibility of the pin.
