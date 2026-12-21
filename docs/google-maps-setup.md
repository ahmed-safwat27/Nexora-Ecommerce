# Google Maps: setup, loader and CSP (Phase 4A)

Scope: the optional "refine delivery location on map" picker in checkout. Maps
is a convenience only. The written address is always what is used for delivery,
and every failure path below leaves checkout fully usable.

## 1. Loader architecture

| Piece | File | Role |
|---|---|---|
| Loader state machine | `lib/maps/google-maps-loader.ts` | Framework-free. Injects the script once, waits for Google's `callback`, then `importLibrary()`s the libraries. Typed failures, retry, auth-failure hook. Browser globals are injected, so it is unit-tested with fakes. |
| React hook | `lib/hooks/use-google-maps-loader.ts` | One shared loader per page. Loads only while the map sheet is open. Returns `{ status, reason, retry }`. Never throws. |
| Picker | `components/checkout/location-picker.tsx` | Builds the map only when `status === "ready"`; SDK construction is wrapped in `try/catch`; shows a localized message per failure reason. |
| Messages | `lib/i18n-dictionaries/{en,ar}.ts` | `mapNotConfigured`, `mapAuthFailed`, `mapLoadFailed` (plus existing `mapUnavailable`, `writtenAddressStillUsed`, `tryAgain`). |

### The race condition that was fixed

The old loader resolved on the script's `load` event while requesting
`loading=async`. Google documents that with `loading=async` the API is not
guaranteed to be usable at `load`; code must run from the `callback` parameter
and import each library with `google.maps.importLibrary()`. The picker then
called `new google.maps.Map(...)` inside a React effect, so an unlucky timing
would throw and the route error boundary would replace the whole checkout page.

Now: the script URL carries `loading=async&callback=__nexoraGoogleMapsReady`.
The promise resolves only after the callback fired, `importLibrary("maps")` and
`importLibrary("geocoding")` completed, and `Map`, `Marker` and `Geocoder` exist
on `google.maps`. Anything else is a typed failure.

### Failure reasons

| Reason | Cause | Retry offered | Message |
|---|---|---|---|
| `missing-key` | `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` empty | no | `mapNotConfigured` |
| `script-error` | network/CSP/ad-blocker stopped the script | yes | `mapLoadFailed` |
| `timeout` | no callback within 15 s | yes | `mapLoadFailed` |
| `auth-failure` | Google called `gm_authFailure` (bad key, referrer not allowed, API not enabled, billing off) | no (sticky for the page) | `mapAuthFailed` |
| `init-failure` | library import failed, class missing, or `new Map` threw | yes | `mapLoadFailed` |

Duplicate protection: one shared in-flight Promise; an already loaded API is
reused; a script injected by another module instance is awaited rather than
duplicated. The `<script>` receives the page's CSP nonce.

The script URL also sets `region=EG` (Nexora delivers inside Egypt) and
`language=en|ar` from the active locale. Google fixes the language when the
script first loads, so switching language after the map was opened takes
effect on the next full page load.

## 2. Content Security Policy

Source of truth: `lib/security-headers.ts`, applied by `proxy.ts` on every
request (the nonce is shared by the request and response headers).

Added in Phase 4A, and nothing else:

| Directive | Added | Why it is needed |
|---|---|---|
| `style-src` | `https://fonts.googleapis.com` | The Maps UI (zoom control, attribution) requests the Roboto stylesheet. Listed in Google's CSP guide. |
| `font-src` | `https://fonts.gstatic.com` | The font files that stylesheet references. Listed in Google's CSP guide. `'self' data:` is kept, so the self-hosted Noto Sans Arabic still works. |
| `worker-src` | `blob:` | The Maps renderer starts workers from blob URLs. Previously there was no `worker-src`, so workers were blocked. |

Deliberately not changed or added:

- `script-src` stays `'self' 'nonce-…' 'strict-dynamic'`. The loader's script is
  created by nonced application code, so `strict-dynamic` trusts it and
  everything Google loads from it. No host, no `'unsafe-inline'`, no
  `'unsafe-eval'` (the latter stays development-only, as before).
- `img-src` and `connect-src` already allow `https:`, which covers map tiles and
  Google's API calls, so they were left alone rather than tightened.
- `frame-src`: Google's guide lists it, but the current integration (map, marker,
  reverse geocoder, no Street View) has not been shown to need it. Add
  `https://www.google.com` only if a browser reports a `frame-src` violation.
- No `*.google.com` / `*.gstatic.com` wildcards.
- Google's sample CSP also lists `'unsafe-eval'` and `blob:` for scripts; these
  were not adopted. If a browser run shows the vector map needs one of them,
  review it individually instead of pasting the sample.

Why site-wide and not only `/checkout`: Next.js client-side navigation keeps
the CSP of the document that was first loaded. A customer going `/cart` ->
`/checkout` never reloads the document, so a route-scoped policy would break
the map for exactly the main flow.

Style nonce: Google's strict-CSP guidance is that the API reuses the nonce of an
existing nonced element for what it inserts. Verified on a production build:
Nexora's HTML already carries the nonce on its scripts and on the
`<link rel="stylesheet">`, so no extra element is needed.

### Geolocation

`Permissions-Policy: geolocation=()` is unchanged. The picker has no
"use my current location" feature (it only offers a draggable pin), so there is
nothing to allow. If a later sub-phase adds that feature, change it to
`geolocation=(self)`, request location only after an explicit click, handle
denial/unavailable states, and do not store device coordinates without the
customer's confirmation.

## 3. API keys and Google Cloud configuration

Environment variable (value never committed, never printed):

- `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` - browser key. Inlined at build time; set it
  in the build environment of each deployment (and `.env.local` for local work),
  then rebuild.

There is currently **no** server-side Google key: all Google calls (map
rendering and reverse geocoding) happen in the browser. If a later phase adds a
server-side Geocoding/Places call, it needs its own separate, private key
(`GOOGLE_MAPS_SERVER_API_KEY` or similar, no `NEXT_PUBLIC_` prefix) restricted
by server IP address and by API. Never reuse the browser key server-side.

Checklist in Google Cloud Console:

1. A project with **billing enabled** (Maps will not serve otherwise; Google
   shows its own error overlay and calls `gm_authFailure`).
2. Enable **Maps JavaScript API** and **Geocoding API** (the picker uses the
   JavaScript `Geocoder`). Enable Places only if search/autocomplete is added later.
3. Create a key for the browser. **Application restriction**: Websites (HTTP
   referrers). **API restriction**: Maps JavaScript API and Geocoding API only.
4. Allowed referrers (adjust to your real domains):
   - production: `https://your-domain.com/*` (and `https://www.your-domain.com/*` if used)
   - staging: `https://staging.your-domain.com/*`
   - local development: `http://localhost:3000/*`
5. Monitoring and cost control: set a budget alert, per-API daily quotas, and
   review Metrics for unexpected usage.
6. Rotate the key if it is ever committed or leaked (it is public in the
   browser by design, which is why restrictions matter).

## 4. Verifying in a real browser (not done in the sandbox)

No browser or real key was available when Phase 4A was implemented, so the
following has not been run and must be checked once with a restricted test key:

1. `npm run build && npm start` with the key in `.env.local`.
2. Open `/cart` -> `/checkout` (soft navigation), open the map sheet. The map
   should render, the pin drag should work, and the console should show no CSP
   violations. Repeat after a hard reload on `/checkout`, in English and Arabic,
   on desktop and a phone.
3. If a violation appears, note the directive and blocked URI and add only that
   origin, with a reason, to `lib/security-headers.ts` and this document. To
   investigate without enforcing, temporarily duplicate the policy into a
   `Content-Security-Policy-Report-Only` header and read the console.
4. Failure drills: empty key (expect `mapNotConfigured`), key restricted to
   another referrer (expect `mapAuthFailed`), block `maps.googleapis.com` in
   devtools (expect `mapLoadFailed` and a working retry). In every case the
   address fields must keep what was typed and "Place order" must still work.

## 5. Phase 4B: map picker behavior

The map stays optional. The written address is always sufficient, and nothing
below can remove or rewrite it without an explicit customer action.

### 5.1 Lifecycle

| Module | Responsibility |
|---|---|
| `lib/maps/map-picker-controller.ts` | Owns exactly one Google `Map` and one `Marker` per sheet visit. Position changes are imperative (`setPin`); nothing is constructed after creation. One live controller per DOM element (a second one destroys the first). `destroy()` removes every listener and detaches the marker. |
| `lib/maps/location-picker-session.ts` | Framework-free state machine: draft pin, reverse/forward lookup status, suggestion, notices. "Latest action wins" sequencing, so a late response can never overwrite a newer pin. |
| `lib/maps/geocoding.ts` | Reverse and forward lookups returning typed outcomes (never throwing), 10 s timeout, suggestion selection. |
| `lib/maps/coordinates.ts` | Client-side coordinate checks (same bounds as the server) and keyboard nudge math. |
| `lib/maps/pin-address.ts` | Ties a confirmed pin to the address text it was confirmed against. |
| `components/checkout/location-picker.tsx` | UI only. Its map effect depends on `[status, open, mapAttempt, session, markerTitle]`, never on the pin, so moving the pin cannot rebuild the map. |

Fixed from the audit (M1): the old effect depended on the draft position and
rebuilt the Map and Marker on every move (flicker, zoom reset, leaked
instances). Zoom and camera are now untouched while the pin is dragged.

### 5.2 Pin to address (reverse geocoding)

1. Drag end, click/tap, "place at map center" or a nudge produces a position.
2. The position is validated first. NaN, infinite, out-of-range and
   out-of-Egypt values are rejected: the marker snaps back to the last valid
   pin, a localized notice is shown, and no request is made.
3. A valid position becomes the draft (rounded to 7 decimals, about 1 cm) and
   is reverse geocoded. Rapid nudges are debounced (600 ms). No lookup happens
   for the initial position.
4. A suggestion appears with the exact text that would be written. The street
   field changes only if the customer presses "Use this as my address"; "Keep
   what I typed" dismisses it, and "Undo" restores the previous text.
5. If lookup fails or finds nothing, the coordinates are kept and a notice says
   the written address is still used.

The applied text is a short street line (street number and route), never the
city, governorate or postal code. Plus-code results are never suggested.

### 5.3 Address to pin (forward geocoding)

"Find my address on the map" is an explicit button, never per keystroke. It
sends the typed street and city (the city is optional) with `region=EG` as a
bias, not a restriction. The result is validated with the same Egypt bounds as
the server. On success the pin moves and the map zooms in; on no result,
failure, timeout or an out-of-area result, the previous pin is kept and a
localized message appears. Approximate matches say so. Forward lookup never
writes any text.

### 5.4 Keeping pin and text consistent

- A confirmed pin is tied to the street and city it was confirmed for
  (case, spacing and Unicode-insensitive).
- If either changes afterwards, the pin is withheld from the order (the hidden
  inputs are emptied) and the customer is offered "Keep pin for this address",
  "Change" or "Remove". Only a pin confirmed for the current text is ever
  submitted.
- Street and city are controlled inputs in `checkout-form.tsx` so the picker can
  read them. All other fields are unchanged.
- Apartment, floor and delivery notes (Phase 4E): there is now a dedicated,
  optional **Delivery notes** field (300 characters, Arabic and English) that
  stays separate from the street address. It is stored only in the order's
  immutable address snapshot, never in the saved address, and has no effect on
  the pin. Nothing overwrites the street field without an explicit confirmation,
  and Undo still restores it.

### 5.4a Switching saved addresses (Phase 4E)

- Choosing a saved address replaces the address fields **and** the map state in
  one step: the picker is re-created with that address's own saved pin (or no
  pin). The pin, the text snapshot it is tied to, Undo history and any
  in-flight forward or reverse lookup therefore always belong to the address
  now in the form; a pin confirmed for one address can never be submitted with
  another.
- After switching, every 5.4 rule applies to the newly selected address: editing
  its street or city withholds the pin, and a failed lookup keeps the previous
  valid pin.
- Choosing "Use a new address" clears the fields and the pin.
- No stale result after switching (Phase 4F): the picker session is cancelled
  when its picker unmounts, so a forward or reverse lookup still in flight for
  the previous address resolves into nothing: no suggestion, no marker move, no
  pin. The picker writes into the form only from the customer's own apply/undo
  clicks, never from an asynchronous result. Verified on the real picker session
  with a fake geocoder.
- Not browser-verified: the rules above are enforced by tests of the state
  model, the real session, the rendered markup and the component wiring; no
  real map session was run. The exact browser checks still required are listed
  in `docs/release-readiness.md` ("Phase 4 browser verification (Phase 9)").

### 5.5 Coordinate validation

- Client: `checkCoordinatePair` (finite numbers, global ranges, Egypt box). The
  box constants now live in `lib/egypt-bounds.ts` and are re-exported by
  `lib/validators.ts`; a test asserts client and server agree across a grid.
- Server (`parseOptionalLocation`): still optional and still drops invalid
  input. New: only plain decimal strings are accepted, so hex, exponent and
  padded spellings that `z.coerce.number()` would accept are rejected. A lone
  latitude or longitude is never stored.
- No Prisma schema change.

### 5.6 Marker technology decision: keep legacy `google.maps.Marker` for now

Google deprecated `google.maps.Marker` on 21 Feb 2024 (v3.56) and recommends
`AdvancedMarkerElement`. Google also states that the legacy marker is not
scheduled for discontinuation and that at least 12 months' notice will be given
before it is. Advanced markers require the `marker` library and a Map ID.

Decision: keep the legacy marker in Phase 4B.

- A Map ID is a Google Cloud resource that cannot be invented or hard-coded,
  and none exists for this project.
- Advanced marker dragging and focus behavior cannot be verified without a
  real browser and key, and this sub-phase must not ship unverified map code.
- Keyboard and pointer-free access does not depend on the marker: it comes from
  the explicit buttons (section 5.7), so the marker choice does not affect
  accessibility.
- The marker is touched only inside `map-picker-controller.ts`, so migrating is a
  change to that one file.

Migration plan (a later sub-phase, once a browser and key are available):

1. Create a Map ID in Google Cloud Console and add the optional
   `NEXT_PUBLIC_GOOGLE_MAPS_MAP_ID` variable (documented in `.env.example`,
   not secret, inlined at build time).
2. Add `marker` to `GOOGLE_MAPS_LIBRARIES` and `AdvancedMarkerElement` to the
   loader's readiness check.
3. In the controller, when a Map ID is configured use
   `AdvancedMarkerElement` (`gmpDraggable: true`, `title`, `position`,
   `map`), and otherwise fall back to the legacy marker so manual address entry
   and the picker still work without a Map ID.
4. Re-verify in a browser: drag, click-to-place, focus ring, screen reader name.

### 5.7 Keyboard and screen-reader access

Google's legacy marker cannot be dragged with a keyboard, and focusing the map
alone does not make dragging accessible, so the picker provides real
alternatives:

- "Place pin at map center": pan the map with the arrow keys (Google's built-in
  keyboard shortcuts stay on), then place the pin at the center.
- Four nudge buttons (north, south, east, west), about 24 px per press at the
  current zoom. The group keeps left = west, right = east in RTL.
- "Find my address on the map".
- Click or tap the map to place the pin.
- Confirm and Cancel are native buttons. Confirm is disabled until a pin
  exists and points at an explanation.
- The map region, marker (`title`) and nudge group have accessible names, and
  lookup status is announced through a polite live region.

### 5.8 Failure matrix (the address form is usable in every row)

| Situation | What the customer sees | Pin / text |
|---|---|---|
| No API key | `mapNotConfigured` | unchanged |
| Invalid key, wrong referrer, billing off | `mapAuthFailed`, no retry | unchanged |
| Script blocked / offline | `mapLoadFailed` + Try again | unchanged |
| Map construction throws | `mapLoadFailed` + Try again (rebuilds the map) | unchanged |
| Reverse lookup fails or times out | notice, coordinates kept | text unchanged |
| Reverse lookup finds nothing | notice, coordinates kept | text unchanged |
| Find address: no result / error / out of area | localized message | previous pin kept |
| Invalid or out-of-area pin | notice, marker returns to last valid pin | unchanged |
| Address edited after confirming a pin | "keep / change / remove" prompt, pin withheld from the order | text as typed |

No automatic geolocation exists, and `Permissions-Policy: geolocation=()` is
unchanged.

### 5.9 Browser checks still required (not run in the sandbox)

In addition to section 4: drag the pin repeatedly and confirm the map does not
flicker or change zoom; click to place; nudge with the keyboard; "Find my
address" with a real Cairo address, a nonsense address and an address abroad;
drag to a spot with no address; apply and undo a suggestion; confirm a pin and
then edit the street; repeat in Arabic (RTL) and on a phone.

## 6. Phase 4C additions that touch the map

- **Stale address lookups (carry-over from 4B).** "Find my address on the map"
  is now bound to the street and city it was started with. If either changes
  before the result arrives, the result is discarded; if it changes after the
  pin moved but before the customer confirmed, the pin goes back to the previous
  valid one (or is removed if there was none). A result for address A can never
  be confirmed as the location of address B. Edits that only change case or
  spacing do not count, a pin the customer placed by hand is never undone by
  later text edits, and a lookup is still only ever started by the button. The
  customer sees "Your address changed after the lookup, so that result was
  discarded. Search again for the new address."
- Street and city now come from the checkout form's single state model, together
  with every other field, and a server error never clears the selected pin.
