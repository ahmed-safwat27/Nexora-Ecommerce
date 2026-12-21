# Nexora Intelligence: architecture, boundaries and security (AI-0)

**Status: planning only.** Nothing in this document is implemented. The repository contains no AI SDK, endpoint, Server Action,
model, environment variable, vector store, embedding or scheduled job (verified by search at the Phase 4D.1 checkpoint). Phase
ordering lives in `docs/roadmap.md`; data facts and metric definitions live in
`docs/nexora-intelligence-data-readiness.md`; how the commerce system works today lives in `docs/architecture.md`.

Terminology: **Verified** means read in this repository. **Requirement** means stated by the product owner in the AI-0 brief.
**Proposed** means an AI-0 recommendation awaiting owner approval. Proposed module names and tool names are illustrative.

## 1. What Nexora Intelligence is

An ecosystem of two specialized assistants on one shared infrastructure core:

| Part | Audience | Purpose |
| --- | --- | --- |
| **Intelligence Core** | internal (no user surface of its own) | shared plumbing: provider abstraction, model configuration, tool registry and execution, conversations, context, memory isolation, permissions integration, usage and cost, errors and observability |
| **Customer AI** | storefront visitors and signed-in customers | product discovery and questions, store policy, the customer's own order status |
| **Admin AI** | administrators | business and operational intelligence over deterministic backend services |

The Core provides shared **infrastructure, not shared unrestricted access**. Each assistant has its own tool registry, context,
data boundary, conversation store scope and quotas. A tool that exists for one assistant is not reachable from the other.

## 2. Product scope and user experiences

### Customer AI (Requirement)

- Natural-language product discovery; search with aliases, typo tolerance and semantic matching only when justified by measured gaps.
- Awareness of the current page and product (as server-validated identifiers, never trusted text).
- Product details from trusted backend sources; comparisons; similar products; budget-aware discovery.
- Store policy and delivery questions; order status for an authenticated customer's **own** orders.
- Arabic and English, RTL and LTR (the application already supports both: `lib/i18n.ts`, `lib/i18n-dictionaries/{en,ar}.ts`).
- Boundaries: anonymous users get public catalog and policy data only; never internal cost, supplier, admin analytics or another
  customer's records; database specifications beat image interpretation; uncertain information is labeled uncertain.

### Admin AI (Requirement)

- Sales, order, inventory (low-stock, slow-moving), profit and margin, refund and cancellation analysis; customer insights
  within permissions; business reports; purchasing recommendations; budget allocation and What-if analysis; external market research.
- Every business number comes from a deterministic backend service. The model may interpret a question and explain a result; it
  must not invent a figure or compute an official number from conversational assumptions.
- Actual internal Nexora data and external public market information are always presented separately and never merged into one figure.

## 3. Overall architecture (Proposed)

Nexora is a Next.js modular monolith (`docs/architecture.md`). The recommendation is to keep it that way for AI-1: the
Intelligence Core is a set of server-only modules inside the monolith, reusing Auth.js sessions, the database-backed role checks,
Prisma, Zod and the existing rate-limit and logging conventions. A separate service is premature (see ADR-AI-001).

```text
 Browser (storefront chat / admin chat)
        |  message + conversation id + page identifiers (untrusted)
        v
 Route handler / Server Action  -- authenticate (Auth.js) -- re-resolve role and user from the database
        |
        v
 Intelligence Core (server-only)
   |- assistant resolver ----- picks Customer registry OR Admin registry from the *server-derived* principal
   |- conversation + context manager (scoped to principal + assistant)
   |- provider adapter (interface) --> model provider(s)          [no provider-specific types leak upward]
   |- tool orchestrator: validate args -> authorize -> rate limit -> execute -> sanitize -> record usage
   |                                   |
   |                                   v
   |                      Domain services (own the business operations)
   |                        catalog, orders (owner-scoped), analytics, inventory, ...
   |                                   |
   |                                   v
   |                          Prisma / PostgreSQL   (the model never sees this layer)
   '- usage, cost, audit, observability
```

Rules that follow from the requirements:

1. The model never touches the database, never receives a connection, and never produces SQL that is executed.
2. A tool is a thin, typed adapter over an existing or new **domain service**; the domain service performs authorization-aware reads.
3. The principal (user id, role) comes from the server session and is re-read from the database for administrators, exactly as
   `requireAdminPage` and the admin Server Actions do today. Roles, permissions or user ids supplied by the client or the model are never used.
4. Tool results are data, never instructions (see section 7).

## 4. Intelligence Core responsibilities (Requirement, with Proposed shape)

| Responsibility | Proposed shape |
| --- | --- |
| Provider abstraction | one internal interface (generate, stream, tool-call round trip, optional vision/embedding capability flags); one adapter per provider; no provider type in domain or UI code |
| Model configuration | named model profiles (assistant, purpose, limits, fallback) held in validated server configuration in the style of `lib/env.ts`; switching a profile needs no code change |
| Tool registry | two registries (Customer, Admin) assembled at runtime from the server-derived principal; a tool is registered for exactly one assistant |
| Tool execution orchestration | single pipeline: schema validation, authentication, authorization, rate limit, execution with timeout, output sanitization, usage and audit record |
| Conversation management | persisted threads owned by one principal and one assistant (section 9) |
| Context management | assembles system instructions, page identifiers, a bounded history window and tool results under a token budget; never includes data the principal may not read |
| Memory isolation | no memory shared between users, between assistants, or between a conversation and the human-support thread |
| Permissions integration | one function answers "may this principal run this tool on this resource" using the existing role and ownership rules; extended when the permission model grows (ADR-AI-007) |
| Usage and cost tracking | a row per model call and per tool call: principal, assistant, model profile, token counts, latency, estimated cost, outcome |
| Error handling and observability | follow `lib/observability.ts`: stable event names, safe identifiers, error class and code, **no message content and no prompts in logs** |

### Provider independence

The design must not depend on one vendor. Provider capabilities are **evaluated during AI-1 planning, with no commitment now**.
Evaluation criteria to record: tool/function calling reliability, structured output, streaming, vision, Arabic and English
quality (including dialect handling), latency, context length, pricing and cost controls, rate limits, data-retention and
training terms, regional availability and data residency, outage behavior, and SDK maintenance. The adapter interface is the
reversibility guarantee: replacing a provider must touch only an adapter and a model profile.

## 5. Domain boundaries

| | Core | Customer AI | Admin AI |
| --- | --- | --- | --- |
| Principal | derived server-side | anonymous or customer | database-verified administrator |
| Data it may read | none directly | public catalog, store policy, **own** orders and own delivery address only on request | analytics services, inventory, orders, payments, customers within permissions, external research results |
| Never reachable | any table by SQL | cost, supplier, margin, analytics, other customers, admin notifications, audit log, support threads of others | secrets, other administrators' private notifications unless a tool is explicitly defined for it |
| Tools | none of its own | read-only catalog and order tools | read-only analytics tools; later draft-producing tools (AI-6) |
| Conversations | storage and isolation mechanism | threads keyed to customer (or anonymous session) | threads keyed to administrator |
| Writes | none | none | none until AI-6, and then only through approved drafts |

Domain services own the actual business operations. An AI tool calls a service; it never reimplements pricing, stock, coupon,
order-transition or payment logic. The existing authoritative rules (`lib/commerce/money.ts`, `lib/order-utils.ts`,
`lib/admin/inventory.ts`, the catalog queries in `lib/actions/product.actions.ts`) stay the single source of truth.

## 6. Tool and API contracts (conceptual)

Not an implemented API. Each tool is described by this contract:

| Field | Meaning |
| --- | --- |
| `name`, `assistant` | unique name; `customer` or `admin` (never both) |
| `inputSchema` | strict schema (Zod, as elsewhere in the codebase); unknown keys rejected; every free-text field length-bounded |
| `outputSchema` | strict schema; contains **no** fields outside the tool's data classification |
| `principalRequirement` | anonymous / authenticated customer / administrator, plus any permission name |
| `dataClass` | `PUBLIC`, `CUSTOMER_OWNED`, `INTERNAL`, `RESTRICTED_FINANCIAL` (section 7.2) |
| `effect` | `read` or `draft` (produces a proposal only); no `write` effect exists before AI-6 |
| `limits` | rate class, per-call timeout, maximum result size |
| `audit` | none / usage-only / audit-event (for sensitive reads and every draft) |
| `provenance` | every result carries source type (`internal` or `external`), definition id for metrics, and a time range or retrieval time |

Result envelope: `{ ok, data, provenance[], uncertainty?, notices[] }`. Errors return a safe code and a user-presentable reason,
never raw database or provider errors.

### Candidate tool catalogues (illustrative; names provisional)

| Assistant | Candidate tools | Backed by (Verified today) | Gap |
| --- | --- | --- | --- |
| Customer | `searchProducts`, `getProductDetails`, `compareProducts`, `getSimilarProducts` | catalog queries (`getCatalogProducts`, product reads), `contains` search on name, description, brand, category, SKU | no aliases, typo tolerance or structured specifications |
| Customer | `getStorePolicy`, `getDeliveryInfo` | shipping constants in `lib/commerce/money.ts` (EGP 75, free from EGP 1,500 after discounts, tax zero) | no policy or delivery-time content found; return/refund policy undefined |
| Customer | `getMyOrders`, `getMyOrderStatus` | owner-scoped order read pattern (`findFirst({ id, userId })` in `app/(root)/order/[id]/page.tsx`), `Order`, `OrderItem`, `Payment` | needs a reusable service rather than page-local queries |
| Admin | `getSalesSummary`, `getOrderAnalytics`, `getTopProducts`, `getPaymentBreakdown` | dashboard aggregates in `app/(root)/admin/page.tsx`, `lib/admin/analytics.ts` | queries are inline in the page; metric services must be extracted and fixed first |
| Admin | `getInventoryStatus`, `getStockMovements`, `getLowStock` | `ProductVariant.stock`, `InventoryTransaction` ledger | slow-moving, reserved and incoming undefined |
| Admin | `getProfitAndMargin`, `getPurchasingSuggestions` | none | product cost, supplier and purchase data do not exist |
| Admin | `getRefundAnalysis` | none usable | refund amounts are not stored |
| Admin | `researchMarket` | none | external fetch layer and source records (AI-5) |

## 7. Security and permission model

### 7.1 Principles (Requirement unless marked)

- Server-side authentication **and** authorization on every tool execution, not once per conversation.
- No trust in client-provided roles, permissions, user ids, conversation ownership or page context.
- Least privilege: a tool sees only what its output schema needs; list tools return bounded, projected fields.
- Separate Admin and Customer registries; a tool cannot be resolved by name across registries.
- Per-user and per-assistant conversation isolation (section 9).
- Rate limits and usage quotas per principal and per assistant, plus a global spend ceiling.
- Audit logging for sensitive operations and every draft.
- Source tracking for every external research claim.

### 7.2 Data classification (Proposed)

| Class | Examples (Verified fields) | Who may reach it through AI |
| --- | --- | --- |
| `PUBLIC` | active products, categories, variants' price and availability, shipping constants, published policy | everyone, including anonymous |
| `CUSTOMER_OWNED` | the signed-in customer's orders, items, payment status, address | that customer only; minimized |
| `INTERNAL` | stock counts, inventory ledger, order and customer lists, payments, support threads | administrators |
| `RESTRICTED_FINANCIAL` | cost, margin, supplier terms, profit (none stored yet) | administrators with an explicit permission, when it exists |

Personal data minimization: names, emails, phone numbers and full addresses are not placed in model context unless a tool
result needs them to answer the principal's own question; admin notification text already omits them by design
(`docs/architecture.md`, Phase 7).

### 7.3 What the existing code already gives us (Verified)

- Session identity via Auth.js; admin checks that re-read the role from the database (`requireAdminPage`, admin actions, `isAdminRole`).
- Owner-scoped customer queries (`userId` in the `where` clause) for orders; unique `(userId, checkoutKey)` for idempotent checkout.
- Zod validation at the untrusted-input boundary; money as integer cents; immutable order snapshots (`OrderItem`).
- `AdminAuditEvent` (actor, action, resourceType, resourceId, JSON metadata) with these actions written today: `category.archived`,
  `category.updated`, `inventory.adjusted`, `order.status_changed`, `payment.cod_collected`, `product.archived`, `product.deleted`, `product.updated`.
- An in-memory per-instance rate limiter with named configurations (`lib/rate-limit.ts`); it states itself that it is not shared
  across instances and fails open.
- Safe failure logging that omits arbitrary messages and stacks (`lib/observability.ts`).
- A nonce-based Content Security Policy and security headers (`docs/architecture.md`, Phase 6).

### 7.4 What is missing (Verified) and must be solved before relying on it

- Authorization is a single role string, `"ADMIN"` or `"USER"`; there are no permissions, so "customer insights within authorized
  permissions" and approvers for AI-6 need a model first (ADR-AI-007).
- Rate limiting is single-instance memory: AI quotas need a shared store if more than one instance runs, and cost-based quotas need persisted usage.
- No job scheduler, no usage store, no conversation store, no draft store.

### 7.5 Prompt-injection defenses (Proposed)

The attack surface is anything the model reads that an attacker can influence: customer messages, product names and
descriptions entered by administrators, order notes and address text, support messages, image content, and fetched web pages.

1. Instruction hierarchy: system instructions are authored by Nexora only; everything else is delimited and labeled as untrusted data.
2. Authority never comes from model output: authorization is evaluated from the server-derived principal, not from what the model says it is allowed to do.
3. Tools are the only side channel, they validate their own arguments, and read tools cannot cause writes.
4. Retrieved text (product, web, image OCR) is passed in data fields, never concatenated into instructions; stripped of markup that could render links or images to the user unless explicitly allowed.
5. Output handling: model output is rendered as text, not HTML; links and images are allow-listed; no automatic fetching of model-supplied URLs.
6. External research (AI-5): allow-listed fetch layer, size and content-type limits, no cookies or credentials, no internal data in outbound requests, every claim stored with its source and retrieval time.
7. Images (AI-5): treated as untrusted input; stated product specifications from the database prevail over anything read from an image.
8. Adversarial test suites are part of AI-1 acceptance and are repeated in AI-8.

## 8. Controlled AI actions (Requirement)

Sensitive operations are never executed by the model. The only permitted flow:

1. The AI **proposes** a change.
2. The backend creates or validates a **draft** (a stored, typed, expiring proposal; nothing else changes).
3. An explicitly authorized **human reviews and approves** it.
4. **Permissions are checked again** at approval time, with a fresh database read.
5. The backend **executes** through the existing domain service (which re-validates all business rules).
6. The result is recorded in an **audit log** linking proposal, approver and outcome.

No automatic financial, deletion, price, inventory or purchasing action exists. The model cannot approve its own draft; the
proposer and approver identities are recorded separately. A draft whose underlying data changed since it was created is rejected
and must be regenerated. This lands in AI-6; AI-1 to AI-5 contain only read tools.

## 9. Conversation and memory isolation (Proposed)

- A conversation is owned by exactly one `(principal, assistant)` pair. Reads and writes always filter on the server-derived owner; a conversation id from the client is never sufficient by itself.
- Anonymous Customer AI conversations are bound to an unguessable session identifier, short-lived, and never promoted to a user's history without an explicit login step and a documented rule.
- No cross-assistant memory: Admin AI never sees Customer AI threads and vice versa. No cross-user memory: nothing learned from one user enters another user's context.
- **Memory tiers:** (a) turn context, discarded; (b) conversation history, bounded window, retained per a retention rule; (c) optional long-term user preferences, opt-in only, stored separately, deletable. Business facts are never "remembered" by the model: they are re-fetched from services each time.
- Existing `SupportConversation` / `SupportMessage` are for **human** support (one thread per customer, sender roles `CUSTOMER` and `ADMIN`). They are not reused for AI conversations and AI text is never written into them without a separate, explicit hand-off feature (ADR-AI-008).
- Admin conversations can contain restricted business data and are classified accordingly; deletion and retention rules are set in AI-1.
- Page context is passed as identifiers (a product slug, a category) that the server re-resolves; it is not free text from the page.

## 10. Language, direction and presentation

Replies follow the user's language (Arabic or English, as `lib/i18n.ts` locale handling already distinguishes) and layout
direction; numbers and currency use the existing formatting helpers, not model arithmetic. Product text is shown in the language
it is stored in. Arabic quality is an explicit provider evaluation criterion and an AI-2/AI-8 test dimension.

## 11. Architectural decisions

Status values: **Directed** = required by the product owner's brief; **Proposed** = AI-0 recommendation to be approved.

| ID | Decision | Status | Reason and reversibility |
| --- | --- | --- | --- |
| ADR-AI-001 | Intelligence Core is server-only modules inside the existing monolith for AI-1 | Proposed | no independent deployment need today (same reasoning as `docs/architecture.md` Phase 1 decision 1); module boundary keeps extraction possible |
| ADR-AI-002 | Provider-agnostic adapter interface; no provider commitment now | Directed | evaluate in AI-1; adapters are replaceable |
| ADR-AI-003 | Separate Customer and Admin tool registries | Directed | prevents capability leakage by construction |
| ADR-AI-004 | The model has no database access and executes no SQL | Directed | all data through typed domain services |
| ADR-AI-005 | Business numbers come only from deterministic backend services; the model explains | Directed | prevents invented financial values |
| ADR-AI-006 | Sensitive actions follow propose, draft, human approve, re-check, execute, audit | Directed | AI-6 only |
| ADR-AI-007 | Introduce a permission model before Admin AI sees restricted data or AI-6 approvals | Proposed | today's single `ADMIN` string cannot express "customer insights within permissions" |
| ADR-AI-008 | AI conversations are stored separately from human `SupportConversation` | Proposed | different owners, roles, retention and trust |
| ADR-AI-009 | Prefer deterministic search improvements before semantic search or embeddings | Proposed | the brief says semantic matching "when justified"; measure gaps first; no vector store in AI-0 |
| ADR-AI-010 | Usage and cost are persisted per call and enforced by quotas on a shared store | Proposed | the current limiter is per-instance memory |
| ADR-AI-011 | Internal data and external market data are never combined into one number | Directed | source honesty and auditability |
| ADR-AI-012 | The AI track starts only after Commerce Phase 9 and gate G0 | Directed. **Superseded in part 2026-12-05:** the owner approved parallel development, so this no longer gates *development*; it still governs *production release* (`docs/track-b-parallel-execution.md`) | `docs/roadmap.md` section 0 |

## 12. Decisions that need the owner

1. Confirm the phase-numbering reading in `docs/roadmap.md` section 2 (are Commerce phases 5 to 8 completion of existing code?).
2. Define phase 4F.
3. Approve or amend the metric definitions in `docs/nexora-intelligence-data-readiness.md` section 4.
4. Decide whether product cost and supplier data will exist, and in which phase (Admin Core is the natural home), since AI-3 profit and AI-4 depend on it.
5. Choose the permission model direction (ADR-AI-007).
6. Provide store policy and delivery content (none was found in the dictionaries searched).

## 13. AI-1 implementation notes (added 2026-12-05; Track B, `CHECKPOINT_AI1.md`)

Everything above is the AI-0 design. This section records what AI-1 actually built and the decisions it had to make; it does not
change the AI-0 text. Verified = exercised by tests in this repository.

**Layout.** `lib/intelligence/` (pure core, plus `runtime.ts` and `config.server.ts` as the only `server-only` modules),
`app/api/ai/[assistant]/{chat,conversations,conversations/[id]}`, pages `/account/assistant` and `/admin/assistant`,
`components/intelligence/chat-panel.tsx`, `scripts/ai-purge-expired.ts`. ADR-AI-001 (server modules inside the monolith), ADR-AI-002
(provider-agnostic interface), ADR-AI-003 (separate registries), ADR-AI-004 (no model database access), ADR-AI-008 (separate
conversation storage) are implemented. ADR-AI-010 is **partly** implemented: usage and cost are persisted per call and daily quotas are
database-backed (shared across instances), but the per-minute limiter is still per instance. ADR-AI-005/006/007/009/011 are not exercised
by AI-1.

**Identity.** A `Principal` (`{ assistant, userId }`, branded type) is derived from the Auth.js session id plus a fresh database read of the role
via `isAdminRole`, re-checked before every tool execution. The assistant comes from the route. The request body carries only `message` and an
optional `conversationId`; the schema is strict, so a `role`, `userId`, `assistant` or `permissions` field returns 400. Anonymous visitors are
not supported (deferred to AI-2).

**Tool pipeline order** (`tools/pipeline.ts`): assistant boundary, registry lookup (that assistant only), fresh principal check, argument
validation (strict schema, size bounded), tool-level authorization, execution with timeout, output validation (fields outside the output schema
never reach the model), size limit, provenance envelope, usage row. Only the execution step touches a domain service. AI-1 tools: one customer
tool (`getShippingPolicy`, public constants) and one admin tool (`getAssistantStatus`); tools are `effect: "read"` only.

**Storage** (migration `20261205090000_ai_foundation`): `AiConversation` (owned by one `(assistant, user)` pair), `AiMessage` (user text and
sanitized assistant text only; tool arguments and results are never stored), `AiUsageRecord` (metadata only; no content; no foreign key to the user
so cost records survive account deletion; link to the conversation set to NULL on deletion). Nothing is stored for a turn that fails.

**Retention and deletion (decision, configurable).** Conversations expire 30 days after the last message for both assistants
(`NEXORA_AI_RETENTION_DAYS_CUSTOMER/ADMIN`, 1 to 365); admin is not longer than customer because admin threads may hold restricted business data
from AI-3. Expired conversations are unreadable immediately (every read filters on `expiresAt`) and deleted by `scripts/ai-purge-expired.ts`
(run it from a scheduler; none exists yet). The owner can delete a conversation at any time; deleting the user cascades; usage rows are kept
365 days (`NEXORA_AI_USAGE_RETENTION_DAYS`) and contain no content.

**Quotas.** *(AI-1 text; the daily-quota mechanism described here was replaced in AI-1.1, see section 13.1.)* Per-minute per user (12 customer, 30 admin) through an async `AiRateLimiter` adapter over the existing in-memory limiter; daily model
calls per user (100 customer, 300 admin) and a platform ceiling (5,000), counted from `AiUsageRecord`. A shared-store limiter, a spend ceiling
in money rather than calls, and alerting are AI-8.

**Configuration** (`lib/intelligence/config.ts`, not `lib/env.ts`): all flags default to off; with the master switch off nothing else is read and
no provider or credential is needed. Malformed flags or an unsafe enabled configuration fail closed to disabled. `NEXORA_AI_PROVIDER` accepts
`none` and `fake` only; `fake` is refused when `NODE_ENV=production`. No credential variable exists until a provider is approved.

**Sanitization.** Model output is stored and rendered as plain text: control and bidirectional-override characters removed, HTML stripped, Markdown
links and images reduced to their text (no link allow-list yet), length bounded. The system prompt is built only from the assistant and locale;
no user, tool or catalog text is ever interpolated into it.

**Not done in AI-1 (deferred):** real provider adapter and its evaluation run (`docs/nexora-intelligence-provider-evaluation.md`), streaming, page
context, anonymous sessions, link allow-list, automatic retry or failover, the permission model, production rate limiting, retention scheduling.

### 13.1 AI-1.1: atomic daily quota enforcement (added 2026-12-06)

**Defects found in AI-1 (reproduced before fixing):** the daily quotas counted `AiUsageRecord` rows before the provider call, while the row was written after it,
so concurrent requests (one instance or many) all passed the same check (12 provider calls against a quota of 3); the count depended on a best-effort audit write, so failed
usage inserts let every request through (6 against 2); and the check ran once per turn although a turn can make several provider calls (5 against 1).

**Design (`lib/intelligence/quota.ts`, table `AiQuotaReservation`, migration `20261206090000_ai_quota_reservations`):**
- **Accounting rule.** Every provider call *attempt* consumes exactly one slot, reserved *before* the call and *never refunded*. Success, provider error, timeout and a crash
  between reservation and call all cost one slot. A tool-using turn that makes three provider calls costs three slots. A request denied or rejected earlier (bad input,
  unknown conversation, rate limit) costs nothing.
- **Scopes.** Per user per assistant (`NEXORA_AI_DAILY_CALLS_CUSTOMER/ADMIN`) and platform-wide (`NEXORA_AI_GLOBAL_DAILY_CALL_CEILING`), over the same rolling 24-hour window as AI-1
  (lower bound inclusive, no upper bound so a fast-clock instance can only make the quota stricter).
- **Atomicity.** One transaction takes a transaction-level PostgreSQL advisory lock, counts both scopes, and inserts the reservation. The lock serializes every reservation from
  every instance and process through the database itself and is released at COMMIT/ROLLBACK/disconnect. `lock_timeout` (4 s) is shorter than the transaction timeout (8 s).
- **Fail closed.** If the reservation cannot be made (database error, lock timeout) the provider is not called; the client gets a generic 503 `provider_unavailable`.
  A denied reservation is the existing 429 `quota_exceeded` with no detail (no limit values, scope or remaining count).
- **Audit vs enforcement.** `AiUsageRecord` is unchanged and remains a best-effort audit and cost log. Enforcement never reads it. Invariant, tested: reservations equal provider
  calls; usage rows can be fewer (lost audit writes) but never more.
- **Retention.** Reservations are purged after 48 hours by `purgeExpiredAiData`; enforcement only reads the last 24 hours.
- **Backfill.** The migration copies the last 24 hours of `MODEL_CALL` usage rows into the ledger so the switch does not grant a fresh daily allowance.
- **Known trade-offs.** One lock serializes all reservations platform-wide (a few milliseconds each; shard by user if volume ever reaches hundreds per second). A crash between
  reservation and call leaks one slot for at most 24 hours. The per-minute limiter is still per instance (unchanged; the daily quota no longer depends on it).


---

## Amendment 2026-12-15: AI-2 Customer Intelligence (history above preserved)

AI-2 implements the Customer AI described in section 2 on the AI-1.1 core. Everything in sections 1-11 still holds; what changed:

* **Anonymous Customer AI** is implemented as a separate identity type (`AnonymousPrincipal`, no `userId`), separate storage (`AiAnonSession`, `AiAnonMessage`) and a separate quota path. Section 7's rule
  "anonymous visitors reach PUBLIC tools only" is enforced by a tool `audience` field whose default is signed-in-only. It is **off by default** and, until Track A's proxy allow-list admits its three paths
  (dependency AI2-T1), unreachable by signed-out visitors.
* The customer registry now holds seven tools (six PUBLIC, one CUSTOMER_OWNED). The AI-0 "candidate tool catalogue" names were provisional; the final names are in `docs/customer-intelligence.md`.
* Product facts come only from backend services. Page context is a server-verified `{ type, slug }`, never client text.
* No provider was selected, and no AI SDK, vector store, embedding service or Redis was added.

Full design: `docs/customer-intelligence.md`. Evaluation: `docs/customer-ai-evaluation.md`. Checkpoint: `CHECKPOINT_AI2.md`.
