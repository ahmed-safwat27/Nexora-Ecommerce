# Checkout form: DOM verification (Phase 4C)

This is **sandbox verification in jsdom, not a browser test.** It proves how the
real `CheckoutForm` and the real `placeOrderAction` behave under React 19. It
does not prove real-browser behavior or anything about Google Maps.

## Why it exists

The repo has no DOM test library and Phase 4C adds none (no new dependencies).
The form-reset behavior of React 19 cannot be reasoned about reliably, so it was
measured.

## Findings (React 19.2.4, jsdom)

`form-reset-experiment-1.mjs.example` compares the Phase 4B style with a
controlled form, both using `<form action={formAction}>`, after a server action
returns an error:

| | text field | payment radio |
|---|---|---|
| Uncontrolled (`defaultValue`, `defaultChecked`), the Phase 4B state | **cleared** | **reset to COD** |
| Controlled by state, `action` prop only | kept | **reset to COD** (React state says PAYMOB, the DOM shows COD) |

So controlled inputs alone are not enough: after the automatic form reset React
does not re-apply a controlled radio's `checked`.

`form-reset-experiment-2.mjs.example` tests the chosen design: keep `action` as
the fallback for a submit made before hydration, but handle `onSubmit` with
`event.preventDefault()` and `startTransition(() => formAction(new FormData(form)))`.
Result: text and payment method kept after a failure and after a retry, one
dispatch per submit, pending state works, hidden fields still reach the server.
React skips its own action handling (and the reset) when the submit event is
default-prevented.

## The end-to-end harness

`checkout-form-dom-harness.tsx.example` renders the real form and the real
action with the session, database, payments and redirect stubbed, and checks
(53 checks, all passing on the Phase 4C code):

- each invalid field (name, street, city, postal code, country, phone): real Zod
  error shown on that field, focus on it, every value, the payment method, the
  map pin and the checkout key preserved, no order created, and the error clears
  once that field is edited while its value stays;
- stock changed, coupon invalid, unexpected order-creation failure: curated
  message only, nothing internal (stack, host, password) on the page, everything
  preserved, one server attempt each;
- Paymob initialization failure: the "order is saved" message, provider secrets
  not shown, everything preserved; the retry reuses the same key and resolves to
  the saved order (no duplicate);
- the checkout key stays stable even when the parent passes a new one, and every
  server attempt used one key;
- three submits in the same tick reach the server once;
- success redirect to the order page and the confirmed pin stored in the address
  snapshot;
- editing the street after a pin was confirmed withholds the pin;
- Arabic digits survive a failed submit as typed and are stored as ASCII.

Against the Phase 4B form the same harness fails the checks for payment
reverting to COD, no focus on the invalid field, and stale errors, which is how
it was confirmed to be sensitive to the bugs.

## How to run it

```bash
npm i --no-save jsdom                       # not saved to package.json
mkdir .tmp-verify && cp docs/verification/checkout-form-dom-harness.tsx.example .tmp-verify/run.tsx
DATABASE_URL=postgresql://u:p@127.0.0.1:5432/x AUTH_SECRET=test-secret-test-secret-test-secret-123 \
  npx tsx --tsconfig tsconfig.json .tmp-verify/run.tsx
rm -rf .tmp-verify
```

(`JSDOM_PATH=/path/to/jsdom` can point at a jsdom installed elsewhere. The
database URL is a placeholder; nothing connects.)
