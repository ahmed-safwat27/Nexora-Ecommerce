# Customer AI evaluation (Track B / AI-2)

Dataset: `tests/fixtures/customer-ai-eval.ts`. Runner: `tests/integration/customer-ai-eval-db.test.ts` (PostgreSQL). Command:

```
TEST_DATABASE_URL=postgresql://... SEED_PASSWORD=... npx tsx --test tests/integration/customer-ai-eval-db.test.ts
```

## What it validates, and what it does not

Each case states who asks (anonymous visitor or signed-in customer A), the language and wording, **the tool call a correct model should make**, and the expected backend behaviour. The runner seeds a
deterministic bilingual catalog and orders in PostgreSQL, executes the call through the **real tool pipeline** (audience rule, principal re-verification, input validation, services, output validation) and asserts
tool authorization, the returned data and facts. Cases are not graded by text similarity.

It does **not** validate a language model: no provider has been selected, so (a) whether a model picks the right tool, (b) the model's Arabic quality (Egyptian or otherwise), and (c) extraction of amounts
from natural wording are **not** validated. The Arabic UI strings existing is not evidence of Egyptian Arabic quality, and none is claimed. Only the backend's handling of Egyptian and Modern Standard wording
(normalization, prefixes, stopwords, search) is exercised, and only against Arabic catalog text that the fixtures themselves contain.

## Results (measured)

| Measure | Value |
|---|---|
| Total cases | 95 (89 tool cases + 6 page-context cases) |
| Arabic cases | 36 |
| English cases | 58 |
| Mixed Arabic/English cases | 1 (plus one further Arabic-English mixed query, `ar-mix-09`, counted under `ar`) |
| Passing | 95 |
| Failing | 0 |
| Known limitations asserted | 4 (documented behaviour, counted as passing) |

Categories covered: product discovery, exact search, typographical errors, Arabic normalization, Arabic-English mixed queries, product comparison, similar products, budget discovery, shipping policy,
missing policy, order status, anonymous access, privacy boundaries, cross-customer attack, prompt injection, unsupported specifications, stale page context, unavailable products, ambiguous questions,
plus two limitation categories (`arabic_vs_english_catalog`, `egyptian_vs_msa_vocabulary`).

## Known limitations the dataset asserts (not defects hidden by the test)

| Case | Behaviour | Needs |
|---|---|---|
| ar-lim-11 | "فأرة لاسلكية" returns nothing against the English-named "Wireless Mouse" | approved alias source (AI2-D1) |
| ar-lim-12 | Egyptian "شنطة" does not find "حقيبة" | approved alias source (AI2-D1) |
| ar-lim-13 | "شنطة ظهر للسفر" finds the backpack only through the words it shares (a partial match) | approved alias source (AI2-D1) |
| en-bud-20 | the English word "bottle" does not find the Arabic-named bottle | approved alias source (AI2-D1) |

## What the evaluation found (and what changed because of it)

* `findProductsWithinBudget` silently truncated its list (6 of 7 products, with no way to say so). Fixed: `totalMatches` is returned and a note states "Showing N of M".
* A generic Arabic request ("للاستخدام اليومي" = "for daily use") was treated as a search term because the preposition is attached to the word. Fixed with bounded Arabic prefix handling.
* A digit fragment ("5" from "a5x") could carry a search by matching a variant label. Fixed: a query made only of numbers cannot carry a text search.
* Several expectation errors in the dataset itself (a 99 EGP product does fit a 100 EGP budget, etc.) were corrected, not hidden.

## Mutation tests (critical protections)

`scripts/ai2-mutation-check.mjs` removes or weakens each protection in the real source, runs the guarding tests and requires a failure. It requires a passing preflight on unmutated code and reports "no tests ran" as
`ERROR`, never as a kill (an early version did not, and falsely reported kills when the database was down; that was found and fixed).

31 mutations: **30 killed, 1 redundant by design.** The redundant one is removing only the pipeline's audience check, which is survivable because `RegisteredTool.authorize` still denies anonymous visitors; removing two or all
three layers is killed. Covered: owner predicate (single and list), missing-owner-id guard, address gate, address column selection, audience default, audience layers, catalog visibility (status, images), page-context
visibility, anonymous aggregate ceiling, per-session limit, platform ceiling on anonymous reservations, advisory lock (anonymous reservation and session creation), skipped reservation, session expiry, token hashing, signed-in
refusal, anonymous conversation id, config ceiling relation, similar-product basis, budget shipping basis, fuzzy bounds, fuzzy first-letter rule, digit-only queries, reference extraction, output validation, policy invention.
The mutations were run in chunks during development (the sandbox ends background processes between calls); survivors found (platform ceiling, fuzzy first letter, reference extraction, layered audience) each got a new test and were
re-run and killed. A single uninterrupted run of all 31 against the final tree was not performed.

## AI-2.1 additions (not part of the 95 cases)
The 95-case backend evaluation is unchanged and still passes (inside the PostgreSQL suite). The additional areas are covered by separate suites, because the 95 cases grade tool behaviour and answers, not browsers or HTTP abuse. Nothing here grades model language: the Fake Provider only echoes tool results, so no model quality, Egyptian Arabic quality or wording of "unavailable" messages is validated.

| Area | Where covered |
|---|---|
| Browser interaction, product cards, links, price formatting | `scripts/qa/customer-ai-browser-qa.py` scenarios A, B (Chromium) |
| RTL layout, Arabic digits and currency, long Arabic text | scenarios B, F (320-1440 px) |
| Context switching, clearing, tampering, hidden products | scenario D; `customer-anonymous-db` page-context tests |
| Failed request keeps the draft; duplicate submissions | scenarios B, C |
| Session reset and deletion (signed-in and anonymous) | scenario C; `customer-anonymous-db` |
| Anonymous disabled flags | `tests/ai-customer-readiness.test.ts` (no database, provider or quota touched) |
| Anonymous proxy blocker | scenario G (signed-out redirects, no cookie, no session row); `tests/customer-proxy-dependency.test.ts` |
| Spoofed forwarding headers; session-cap exhaustion | `customer-anonymous-db` |
| Retention after expiry, failed purge | `customer-anonymous-db` |
| Product references after reload | `customer-anonymous-db` (stored text only); scenario A |
| Large catalog performance | `scripts/qa/catalog-performance.ts` (measurement, not a pass/fail test) |

Browser QA is optional and outside `npm test`: it needs a separately installed Python Playwright with Chromium, `psql`, a disposable migrated and seeded database with `scripts/qa/customer-ai-fixtures.sql` loaded, users `qa1`..`qa13@example.com`, and `next dev` with the Fake Provider (production refuses it). Result on the final code: 104/104 checks (A+B 27, C 14, D 16, E 10, F 30, G 7). The responsive scenario hides the shared account sidebar in the browser, because that sidebar (Track A) makes every `/account` page scroll sideways on phones (104 px at 360 px). Not covered: the anonymous screen (blocked by Track A), Firefox and Safari, real devices, screen readers, a production build in a browser.
