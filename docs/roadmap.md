# Nexora roadmap: Commerce Core and the Nexora Intelligence track

This is the single place that orders the remaining work. It does not replace `docs/architecture.md` (how the system works
today) or `docs/nexora-intelligence.md` (how the AI ecosystem is designed). Nothing here is implemented by the document itself.

Legend: **Verified** = read in this repository at the Phase 4D.1 checkpoint. **Owner-supplied** = stated in the AI-0 brief, not
derivable from the repository. **Assumption** / **Decision needed** = explicitly not a fact.

## 0. Amendment 2026-12-05: approved parallel development (supersedes the AI-0 start rule for development only)

The project owner approved parallel development: **Track A** (Commerce Core, Phases 5 to 9) and **Track B** (Nexora Intelligence,
AI-1 to AI-8) both start from the Phase 4F checkpoint and proceed independently; a later **Track C** integrates and validates both.
This replaces the AI-0 rule below that no AI implementation starts before Commerce Phase 9, **for development**. It does **not**
relax any production requirement: nothing AI-related may be reachable in production until Track A and Track B are complete, merged and
validated, a provider is approved, and the production gate in `docs/track-b-parallel-execution.md` section 4 passes. Ownership,
branches, migration rules and the integration plan are in that document. The AI-0 text in sections 1, 3 and 4 is kept as written for
the historical record and is annotated where it differs.

Status: **AI-1 implemented** on branch `track-b/ai-1-foundation` (`CHECKPOINT_AI1.md`), not production-ready.
*Update 2026-12-06:* **AI-1.1** (atomic daily quota enforcement) is implemented on `track-b/ai-1.1-quota-hardening` (`CHECKPOINT_AI1_1.md`); AI-2 has not started.

## 1. Two independent tracks

```text
Commerce Core   4D.1 (done) -> 4E (done) -> 4F (done) -> 5 Paymob -> 6 Admin Core -> 7 Notifications -> 8 Customer Support -> 9 QA & Production Readiness
                                                                                                                         |
                                                                                                       gate G0 (section 4) |
                                                                                                                         v
Nexora Intelligence   AI-0 (documentation, this checkpoint) ............................ AI-1 -> AI-2 -> AI-3 -> AI-4 -> AI-5 -> AI-6 -> AI-7 -> AI-8
```

AI-0 is documentation only and may happen now. **No AI implementation (AI-1 onward) starts until Commerce Core Phase 9 is
complete and gate G0 is verified.** *[Superseded for development on 2026-12-05, see section 0; still the rule for production.]* The AI track never changes the order or scope of a Commerce Core phase; section 5 lists
optional readiness opportunities that a phase owner may accept or decline.

## 2. Commerce Core sequence

The sequence is **owner-supplied** and preserved unchanged. The right-hand column records what the repository already contains
for each phase (**Verified**), so scope is not duplicated or contradicted.

| Phase | Name (owner-supplied) | Status | Repository evidence |
| --- | --- | --- | --- |
| 4A-4D.1 | Storefront, maps, checkout address fields, address book, migration rollout safety | Complete | `CHECKPOINT_PHASE4A.md` to `CHECKPOINT_PHASE4D1.md`, `docs/address-book.md`, `docs/google-maps-setup.md`, `docs/checkout-address-fields.md` |
| 4E | Multi-address checkout and explicit address saving (as delivered) | **Complete** | Saved-address selection with its pin, opt-in save that creates a new address (never overwrites), order-level delivery notes in the immutable snapshot, no migration (`docs/address-book.md` section 11, `CHECKPOINT_PHASE4E.md`) |
| 4F | Checkout, Address & Maps Integration Closure (owner brief) | **Complete** | Integration audit of Phase 4A-4E; a reproduced and fixed idempotent-replay bug in the explicit address save (it is now bound to the order's committed snapshot); journey, replay, Paymob-boundary and switching tests; migration and rollout rehearsal; documentation. Browser QA is deferred to Phase 9 (`CHECKPOINT_PHASE4F.md`) |
| 5 | Paymob (owner brief) | **Implemented and verified by automated tests (hardened in Phase 5.1: callback integrity); real sandbox evidence outstanding** | Audit of the Phase 4F payment code; fixes for the Arabic country mapping, return-page order resolution, callback amount/currency verification, silent non-application of authenticated collections, intention-response correlation, outbound timeout, webhook body bound and 400-vs-500 semantics, refund/authorization/child-transaction mapping, a concurrent double-collection misclassification, and the pending/resume/retry order-page controls; see `docs/paymob.md` and `CHECKPOINT_PHASE5.md`. No schema change. **Outstanding before Phase 9:** the real Paymob sandbox checklist (`docs/paymob.md`). Refunds remain unsupported by design |
| 6 | Admin Core (owner brief: Admin Core & Payment Reconciliation) | **Implemented and verified by automated tests and browser QA; real Paymob sandbox evidence outstanding** | Baseline audit of every admin area; uniform authorization (database role re-read, in-transaction recheck); same-transaction audit trail; refund-aware dashboard metrics; durable payment reconciliation cases; administrator-recorded, externally verified refunds (Phase 6 never calls a Paymob refund API). `docs/admin-core.md`, `docs/payment-reconciliation.md`, `CHECKPOINT_PHASE6.md`. **Phase 6.1 (financial integrity hardening)** adds server-issued refund operations (no duplicate refund on reload), stricter note `CHECK`s, a Payment row lock shared by the callback processor and refund recording, and a clean no-database test mode (`CHECKPOINT_PHASE6_1.md`) |
| 7 | Notifications (owner brief) | **Implemented and verified by automated tests and browser QA; no external channels** | Customer and administrator in-app notification centers fed only by verified server-side events (checkout, status, payment callbacks, cash collection, persisted refunds, stock, reconciliation); stable per-event identity with database uniqueness; same-transaction emission; EN/AR rendering from structured parameters; one preference; retention policy with a manual dry-run-first purge (**not scheduled**). Email/SMS/push are not built. `docs/notifications.md`, `CHECKPOINT_PHASE7.md`. Two additive migrations. |
| 8 | Customer Support | **Implemented and verified by automated tests and browser QA; human support only, no external channels; retention is an owner decision** | Baseline audit, then many conversations per customer with subject/category/related order, a four-status lifecycle, gapless message sequence with cursor-based read state, author-scoped idempotency, append-only messages, a shared administrator inbox with audited actions, three Phase 7 notification types, new rate limits, EN/AR UI. The baseline's fake automatic reply was removed. See `docs/customer-support.md` and `CHECKPOINT_PHASE8.md` |
| 9 | QA and Production Readiness | Not started | `docs/release-checklist.md`, `docs/release-readiness.md`, and the browser/visual QA items deferred to "Phase 9" in `docs/phase-3e-audit.md` and several checkpoints |

### Phase numbering: a documented inconsistency (not resolved here)

`docs/architecture.md` has historical headings "Phase 5 operations and Egypt payments", "Phase 6 release hardening" and
"Phase 7 admin new-order notifications", and the Prisma schema comments label the support models "Phase 8". Those headings
describe code that already exists and were written under an earlier numbering (the Phase 7 section even says push updates are "Phase 8 scope"; under the owner-supplied sequence Phase 8 is Customer Support). The owner-supplied sequence above reuses
the numbers 5 to 9 for the remaining work. **Assumption:** the remaining phases 5 to 8 complete, harden and verify those existing
foundations rather than rebuild them. **Decision needed:** the owner confirms this. Until then the historical headings are
left untouched (rewriting them would change completed-phase records) and this section is the disambiguation: *in
planning documents, "Phase N" means the owner-supplied sequence in this section; an "(earlier numbering)" note marks the old headings.*

## 3. The Nexora Intelligence track

All AI phases are **owner-supplied** in name and one-line scope; the detail below is proposed by AI-0 and needs owner approval
before each phase starts. Every phase repeats the global rules of `docs/nexora-intelligence.md`: no direct model access to the
database, no model-generated SQL, deterministic backend services for every business number, server-side authorization on every
tool call, and no sensitive action without an authorized human approval (AI-6).

| Phase | Name | Depends on | Hard gate |
| --- | --- | --- | --- |
| AI-0 | Planning & Data Readiness | Phase 4D.1 checkpoint | none (documentation only) |
| AI-1 | Intelligence Core Foundation | Phase 4F checkpoint (development, per section 0); Phase 9 and G0 for production | G0 for production only. **Implemented 2026-12-05** |
| AI-2 | Customer Intelligence | AI-1 | catalog data decisions (specifications, aliases) |
| AI-3 | Admin Intelligence & Business Analytics | AI-1; metric definitions approved | approved definitions (readiness doc section 4) |
| AI-4 | Smart Purchasing Advisor | AI-3; cost and supplier data | schema decisions on cost, supplier, lead time, MOQ |
| AI-5 | Market Intelligence & Product Vision | AI-1; AI-3 recommended | source-tracking and external-content defenses |
| AI-6 | Controlled AI Actions | AI-1; AI-3 and/or AI-4 for what to propose | permission model finer than one `ADMIN` role |
| AI-7 | Proactive Intelligence & Forecasting | AI-3; AI-4 for purchasing alerts | verified history depth; shared job infrastructure decision |
| AI-8 | AI Production Readiness | all earlier phases in scope | evaluation sets, cost budget |

### AI-0: Planning & Data Readiness (this checkpoint)

- **Scope:** audit the repository, document architecture, boundaries, security, data readiness, definitions and this roadmap.
- **Dependencies:** Phase 4D.1 checkpoint.
- **Deliverables:** `docs/nexora-intelligence.md`, `docs/nexora-intelligence-data-readiness.md`, this file, cross-links from
  `docs/architecture.md` and `README.md`, `CHECKPOINT_AI0.md`.
- **Acceptance:** no source, schema, migration, manifest or lockfile changed; links resolve; phase order has no contradiction;
  the checkpoint states what was and was not verified.
- **Security requirements:** none beyond not adding secrets, endpoints or dependencies.
- **Non-goals:** any AI code, SDK, endpoint, model, vector store, job or UI; Phase 4E; schema changes.

### AI-1: Intelligence Core Foundation

- **Scope:** provider adapter interface plus one adapter chosen after the capability evaluation; model configuration; the two
  tool registries and the execution pipeline; conversation and context management with isolation; permissions integration;
  usage and cost tracking; error handling; a minimal chat surface to exercise the core.
- **Dependencies:** Phase 9 complete; G0 verified; owner approval of the provider shortlist.
- **Deliverables:** server-only `lib/intelligence` core (location is a proposal), conversation and usage tables via reviewed
  forward migrations, validated configuration entries, a basic UI shell behind a feature flag, tests with a fake provider.
- **Acceptance:** a test provider drives a tool call end to end; a tool call by an unauthorized principal is rejected before any
  data access; a conversation of user A is unreadable by user B and by the other assistant; usage rows exist per call; the build
  works with the feature flag off and no provider credentials.
- **Security requirements:** secrets only in validated server environment; no client-supplied role or permission is read; tool
  inputs validated by schema; output sanitized; rate limits on a shared store if more than one instance runs.
- **Non-goals:** real business tools beyond a harmless read-only sample, customer data, admin analytics, writes of any kind,
  embeddings, external web access.

### AI-2: Customer Intelligence

- **Scope:** customer assistant over the public catalog: natural-language discovery, search with aliases and typo tolerance
  (semantic matching only if justified by measured gaps), current page and product context, comparisons, similar products,
  budget-aware discovery, store policy and delivery answers, authenticated own-order status, Arabic and English, RTL and LTR.
- **Dependencies:** AI-1; decisions on structured product specifications, alias source and policy content (readiness doc rows
  C1, C2 and C4).
- **Deliverables:** Customer AI tool registry on existing catalog services, owner-scoped order tool, policy source, evaluation set
  in both languages.
- **Acceptance:** anonymous sessions can reach only public catalog and policy tools; an authenticated customer can retrieve only
  their own orders (a test proves another customer's order id returns nothing); no response contains cost, supplier or analytics
  data; uncertain facts are labeled; database specifications win over any image reading.
- **Security requirements:** owner scoping inside the domain service not in the prompt; PII minimization (no phone, no full
  address in model context unless the customer asked about their own delivery); prompt-injection handling for product text
  and customer input.
- **Non-goals:** admin data, purchasing, price or stock changes, human-support replacement, image understanding (AI-5), proactive messages.

### AI-3: Admin Intelligence & Business Analytics

- **Scope:** sales, order, inventory, refund/cancellation, profitability and customer analytics, reports, low-stock and
  slow-moving analysis, all computed by deterministic backend services; the model interprets questions and explains results.
- **Dependencies:** AI-1; approved metric definitions (readiness doc section 4); cost data decision for profit and margin.
- **Deliverables:** analytics services with fixed, tested definitions and a result envelope carrying definition ids and time
  range; Admin AI tool registry over them; report templates.
- **Acceptance:** every number in an answer traces to a service result (test: the model is given a fake provider that tries to
  state a number not in any tool result and the answer pipeline rejects or flags it); definitions match the approved document;
  profit and margin tools return "unavailable: cost data missing" until cost data exists.
- **Security requirements:** admin-only registry, database-backed role check on every call, customer insights limited to what the
  permission model allows, audit log for report exports.
- **Non-goals:** writes, purchasing advice (AI-4), external market data (AI-5), forecasts (AI-7).

### AI-4: Smart Purchasing Advisor

- **Scope:** reorder suggestions, supplier considerations, budget allocation, suggested quantities, cost calculations and
  What-if scenarios.
- **Dependencies:** AI-3; supplier identity, purchase history, lead time, minimum order quantity and product cost data (absent
  today, see the readiness doc); incoming stock semantics.
- **Deliverables:** deterministic reorder and scenario services; Admin AI purchasing tools producing advice only.
- **Acceptance:** scenarios are reproducible from stated inputs; assumptions are echoed back; no tool creates a purchase.
- **Security requirements:** supplier and cost data classified restricted; admin-only.
- **Non-goals:** placing orders or payments (AI-6 at the earliest), supplier negotiation, forecasting models (AI-7).

### AI-5: Market Intelligence & Product Vision

- **Scope:** external research, public market signals, competitor public pricing, product-image understanding, source tracking.
- **Dependencies:** AI-1; an approved external-content policy.
- **Deliverables:** research tool with an allow-listed fetch layer, a source record for every external claim, image analysis tool
  whose output is advisory.
- **Acceptance:** each external claim carries a stored source and retrieval time; internal and external data are never mixed in
  one number; database specifications override image interpretation in every customer-facing path.
- **Security requirements:** fetched content treated as untrusted data and never as instructions; no credentials or internal data
  in outbound requests; uploads validated for type and size.
- **Non-goals:** scraping behind logins, automated repricing, contacting competitors or suppliers.

### AI-6: Controlled AI Actions

- **Scope:** the draft, review, approve, revalidate, execute, audit lifecycle for sensitive changes.
- **Dependencies:** AI-1; at least one of AI-3 or AI-4; a permission model finer than the single `ADMIN` role; approval policy
  per action class.
- **Deliverables:** draft storage, approval UI, execution through existing domain services, audit entries.
- **Acceptance:** nothing executes without an approval by a user who passes a fresh permission check; a draft that went stale
  (data changed) is rejected; every execution has an audit record linking proposal, approver and result.
- **Security requirements:** separation between proposer (AI) and approver (human); idempotent execution; expiry on drafts.
- **Non-goals:** any automatic financial, deletion, price, inventory or purchasing action; self-approval.

### AI-7: Proactive Intelligence & Forecasting

- **Scope:** rule-based alerts, trends, demand forecasting, scheduled insights.
- **Dependencies:** AI-3; AI-4 for purchasing alerts; job scheduling infrastructure decision (none exists today).
- **Deliverables:** alert rules as code with tests, a scheduled insight job, forecast service with stated method and error measure.
- **Acceptance:** an alert fires from a documented rule on fixture data; forecasts publish their method and back-test error;
  insights never exceed the recipient's permissions.
- **Security requirements:** jobs run under a service principal with least privilege; no data leaves through notification text.
- **Non-goals:** autonomous actions, customer-facing proactive messaging.

### AI-8: AI Production Readiness

- **Scope:** security review, accuracy evaluations, performance, privacy, cost controls, monitoring, reliability.
- **Dependencies:** the AI phases in scope.
- **Deliverables:** evaluation suites with thresholds, red-team results, budgets and alerts, privacy and retention review, runbook.
- **Acceptance:** thresholds met and recorded; load behavior and provider-outage behavior demonstrated; per-user and global spend caps enforced.
- **Security requirements:** penetration-style prompt-injection tests; verified tenant/user isolation; verified retention and deletion.
- **Non-goals:** new capabilities.

## 4. Gate G0 (AI-0 wording: "before AI-1 may start")

*Amendment 2026-12-05: G0 no longer gates AI-1 development (section 0). Its items remain requirements of the **production gate**
(`docs/track-b-parallel-execution.md` section 4); AI-1 itself satisfies none of items 1 to 6.*

1. Commerce Core Phase 9 complete.
2. Rate limiting no longer single-instance in-memory if more than one instance is deployed (`lib/rate-limit.ts` documents this limit).
3. Metric definitions in `docs/nexora-intelligence-data-readiness.md` section 4 approved or explicitly deferred per AI phase.
4. A permission model decision: the single `ADMIN` role is either accepted for AI-1 to AI-5 or replaced before AI-6.
5. Provider shortlist and data-handling terms approved by the owner (capability evaluation criteria are in `docs/nexora-intelligence.md`).
6. The full gate (`test`, `lint`, `tsc`, `prisma validate`, `build`) and the PostgreSQL integration suite pass on the Phase 9 baseline.

## 5. Optional Commerce-to-AI readiness opportunities

These are suggestions for the phase owner. They are **not** added to any phase scope by this document; each needs the owner's
decision, and none should block a Commerce phase.

| Phase | Opportunity | Cost | Needs |
| --- | --- | --- | --- |
| 4E | Done in 4E: address rows stay structured and delivery notes live only in the order snapshot. For AI: notes are customer-written free text, so a future assistant must treat them as untrusted data (prompt-injection surface) and as personal data | documentation | nothing |
| 4F | Done in 4F: nothing further for AI beyond the 4E note (delivery notes are untrusted free text) | none | nothing |
| 5 | If refunds are ever enabled, store refunded amount and time so net sales are computable; decide Paymob refund handling definitions | schema + service, only if refunds are in scope | owner decision |
| 6 | Decide whether product cost and supplier belong in Admin Core (the data AI-3/AI-4 need); decide finer permissions than one `ADMIN` string; where the dashboard is touched, keep metric queries in server-only functions rather than inline in pages | decisions; small refactor only if the page is edited anyway | owner decision |
| 7 | Keep the notification type an extensible enum (done in Phase 7: typed definitions + stable event identity); no AI use | none | nothing |
| 8 | Keep human support threads separate from any future AI conversation storage; decide the human hand-off policy | documentation | owner decision |
| 9 | Add the G0 items to the release checklist; include Arabic/RTL checks that AI surfaces will reuse | checklist lines | nothing |

## 6. Rules for changing this roadmap

A change to the Commerce sequence is an owner decision recorded here and in the relevant checkpoint. A change to an AI phase's
scope is made here first; `docs/nexora-intelligence.md` follows. The completed Phase 4D and Phase 4D.1 checkpoints are history and are not edited.

---

## Amendment 2026-12-15: AI-2 Customer Intelligence status (history above preserved)

AI-2 is **implemented on Track B** (`track-b/ai-2-customer-intelligence`, checkpoint `CHECKPOINT_AI2.md`), off by default. It is **not production-ready**: owner decisions AI2-D1..D7 are open, the anonymous
path is blocked on Track A dependency AI2-T1, no live provider has been selected or evaluated, and the Track B/A/C release gates have not been run. AI-3 has not been started.
