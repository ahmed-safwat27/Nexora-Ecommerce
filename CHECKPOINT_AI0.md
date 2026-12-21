# AI-0 checkpoint: Nexora Intelligence planning and documentation integration

Base: the delivered Phase 4D.1 checkpoint (`Nexora_PHASE4D1_checkpoint.zip`), which this task extracted into a new tree and did not
modify. `CHECKPOINT_PHASE4D.md`, `CHECKPOINT_PHASE4D1.md` and every earlier checkpoint are unchanged. **Documentation and
architecture only.** No AI functionality was implemented and Phase 4E was not started.

## Result in one paragraph

Nexora Intelligence (a shared Intelligence Core, Customer AI and Admin AI with separate permissions, tools, contexts and data
boundaries) is now specified in three new canonical documents, cross-linked from `docs/architecture.md` and `README.md`. The
audit found that the repository already contains much of what the AI needs (catalog, stock ledger, orders and payment records,
audit events, owner-scoped queries) and proved several things absent: product cost, suppliers and purchasing data, incoming
stock, refund records, structured specifications, an AI conversation or usage store, and any permission model beyond one role string.
A repository-wide inconsistency in phase numbering was found and documented rather than silently resolved.

## Files inspected

Documentation (every file listed, whole or by targeted search): `README.md`; all of `docs/` (`architecture.md` read in full,
`address-book.md`, `release-readiness.md`, `release-checklist.md`, `checkout-address-fields.md`, `google-maps-setup.md`,
`phase-3e-audit.md` and the other files in the directory by search); every `CHECKPOINT_*.md` by search for roadmap and
phase references; `CHECKPOINT_PHASE4D.md` and `CHECKPOINT_PHASE4D1.md` read.

Schema and code: `prisma/schema.prisma` (all models and enums; Product, ProductVariant, ProductImage, Category, User, Address, Cart,
Order, OrderItem, Payment, PaymentEvent, Coupon, InventoryTransaction, AdminAuditEvent, Notification, SupportConversation,
SupportMessage); migration names (searched for search indexes and the `SALE` reason migration); `lib/admin/analytics.ts`,
`lib/admin/inventory.ts`, `lib/commerce/{checkout,money}.ts`, `lib/order-utils.ts`, `lib/rate-limit.ts` and
`lib/observability.ts` (leading parts), `lib/admin-guard.ts`, `lib/auth-utils.ts`, `lib/env.ts` (searched), `lib/catalog-query.ts` and
the search clauses in `lib/actions/product.actions.ts`, `lib/actions/order.actions.ts` (checkout transaction), `lib/actions/admin.actions.ts`
(order status and cancellation), `lib/actions/support.actions.ts` (access pattern), `app/(root)/admin/page.tsx` (dashboard
aggregates), `app/api/search`, `app/api/locale`, `app/(root)/order/[id]/page.tsx` (ownership), `lib/i18n*`; repository-wide
searches for AI vendors, SDKs, embeddings, supplier, cost, purchase, refund, review, wishlist, scheduler and audit action names.

## Files created and changed

| File | Change |
| --- | --- |
| `docs/nexora-intelligence.md` | **New.** Architecture, product scope, domain boundaries, conceptual tool contracts, security and permission model, controlled actions, conversation and memory isolation, decision records (ADR-AI-001 to 012), owner decisions |
| `docs/nexora-intelligence-data-readiness.md` | **New.** Audited models, reusable functionality, data-readiness matrix (customer, admin, platform), financial and analytics definitions |
| `docs/roadmap.md` | **New.** The repository had no canonical roadmap. Holds the owner-supplied Commerce Core sequence with repository evidence per phase, the AI-0 to AI-8 track (scope, dependencies, deliverables, acceptance, security, non-goals), gate G0, readiness opportunities |
| `docs/architecture.md` | One section added ("Roadmap and Nexora Intelligence (AI-0)") with the links and the numbering note; nothing else edited |
| `README.md` | One short section added ("Roadmap and Nexora Intelligence") |
| `CHECKPOINT_AI0.md` | **New.** This report |

Everything else in the tree is byte-identical to the Phase 4D.1 checkpoint (verified, see below). Three new topical documents
were created rather than ten: no existing document covered AI, the roadmap or the data-readiness question, and architecture
and security details were kept in one AI document instead of splitting them.

## Important architecture decisions

All are recorded in `docs/nexora-intelligence.md` section 11. Directed by the owner's brief: provider-agnostic adapter,
separate Customer and Admin registries, no model database access or SQL, deterministic backend numbers only, the six-step
controlled-action lifecycle, internal and external data kept apart, AI starts after Phase 9. Proposed by AI-0 for approval:
keep the Core as server-only modules in the existing monolith (ADR-AI-001); introduce a permission model before restricted
data or approvals (ADR-AI-007); keep AI conversations separate from human `SupportConversation` (ADR-AI-008); try deterministic
search improvements before embeddings (ADR-AI-009); persist usage and enforce quotas on a shared store (ADR-AI-010).

## Confirmed existing data capabilities (read in the repository)

Catalog with variants, size and color, SKU, per-variant stock and status; an append-only stock ledger with reasons
(`SALE` on order creation, `RETURN` on cancellation, admin adjustments, restock, damage, correction); orders with immutable item
snapshots, coupon discount, shipping and tax, status transitions, delivered and cancelled timestamps; payments with provider,
status, amount, paid time and webhook event records; coupons; an audit table; admin notifications; human support threads;
Arabic and English; validated environment; owner-scoped query patterns; a dashboard computing gross order value, AOV, collected
revenue, pending COD, top products and low stock.

## Missing data and assumptions

**Confirmed missing:** product cost and margin, suppliers, purchase orders, lead times, minimum order quantities, incoming stock,
reservations as a concept, refund records and refunded amounts, structured product specifications, reviews, search aliases or
indexes beyond `contains`, store-policy and delivery-time content, shipped timestamp and carrier data, AI conversation and
usage storage, permissions beyond one role string, a shared rate-limit store, a scheduler. Details and fix types are in the readiness matrix.

**Assumptions (not facts):** the remaining Commerce phases 5 to 8 complete and harden code that already exists (the repository
documents Paymob, notifications and support as built under an earlier numbering); ledger completeness for orders created before the
`SALE` reason migration; sufficient order history for trends. No production data was available or read.

**Decisions needed from the owner:** confirm the phase-numbering reading; define Phase 4F (no repository document defines it);
approve the metric definitions (gross sales, net sales, revenue, COGS, profit, reserved, slow-moving are not defined in code);
decide where cost, supplier and refund data will live; choose the permission model; supply store policy and delivery content.

## Dependencies between AI and Commerce phases

AI-0 now. AI-1 requires Commerce Phase 9 complete and gate G0 (`docs/roadmap.md` section 4: shared rate limiting if multi-instance,
approved definitions, permission decision, provider shortlist, green full gate). AI-2 needs catalog and policy content decisions;
AI-3 needs approved definitions and extracted metric services; AI-4 needs cost, supplier, lead time, MOQ and incoming-stock data;
AI-6 needs a finer permission model. Optional readiness opportunities for Commerce phases (not added to their scope) are in
`docs/roadmap.md` section 5.

## Deliberately not implemented

No AI SDK, API key or environment variable; no AI endpoint, Server Action, route or UI component; no model or migration; no
vector database or embeddings; no scheduled job; no change to payment, checkout, inventory, authentication or any customer
functionality; no AI-1 and no Phase 4E. No source, schema, migration, manifest or lockfile file was touched.

## Verification

Audited versus not verified is stated explicitly below.

| Check | Result |
| --- | --- |
| Only documentation changed | A recursive `diff` against a fresh extraction of `Nexora_PHASE4D1_checkpoint.zip` shows exactly: `README.md` and `docs/architecture.md` modified; `docs/roadmap.md`, `docs/nexora-intelligence.md`, `docs/nexora-intelligence-data-readiness.md` and `CHECKPOINT_AI0.md` added. Nothing else |
| Source, schema, migrations, manifests, lockfile unchanged | `app/`, `lib/`, `components/`, `db/`, `scripts/`, `tests/`, the whole `prisma/` directory, `package.json` and `package-lock.json` are byte-identical to Phase 4D.1; no `.env` file exists in the tree (only `.env.example`, unchanged) |
| Earlier checkpoints preserved | `CHECKPOINT_PHASE4D.md`, `CHECKPOINT_PHASE4D1.md` are byte-identical; the original Phase 4D archive (read-only upload) and `Nexora_PHASE4D1_checkpoint.zip` were only read, never rewritten |
| Links and references | every relative Markdown link in the changed documents resolves; every repository path cited in backticks in the four new documents exists, except `lib/intelligence`, which `docs/roadmap.md` explicitly labels a **proposed** location |
| Phase-order consistency | the Commerce sequence (4E, 4F, 5 Paymob, 6 Admin Core, 7 Notifications, 8 Customer Support, 9 QA and Production Readiness) appears once, in `docs/roadmap.md`, and every other mention (README, architecture link section, intelligence document, checkpoint) agrees that AI-1 onward starts only after Phase 9; the AI phases are listed AI-0 to AI-8 in order |
| Existing automated checks still pass (run on this tree) | `npm test` without a database: 690 tests, 684 pass, 0 fail, 6 skipped (identical to Phase 4D.1); `tsc --noEmit` exit 0; `eslint` exit 0; `prisma validate` valid |

**Not verified:** (1) no PostgreSQL integration suite or production build was re-run, because nothing executable changed (the last
verified results are in `CHECKPOINT_PHASE4D1.md`); (2) no production data was inspected, so history depth, data quality and
ledger completeness for older orders are unknown; (3) the dashboard definitions were read in the code and quoted, but exact range
and tie-breaking behavior of every aggregate was not re-derived; (4) the Phase 4C source is not in this archive; (5) external
facts (provider capabilities, pricing, regional availability, Arabic quality) were **not** researched: AI-0 only defines the
evaluation criteria, as the brief requires; (6) the architecture and tool contracts are design proposals and have not been
validated by a prototype; (7) the owner-supplied roadmap could not be checked against any repository document beyond the
evidence cited per phase.

---

## Addendum 2026-12-05 (Track B): the start rule below is superseded for development

The AI-0 findings above are historical and unchanged. One rule they state, "AI-1 requires Commerce Phase 9 complete and gate G0", was
**superseded for development** when the project owner approved parallel development (Track A Commerce, Track B Intelligence, both from
the Phase 4F checkpoint; Track C integrates later). The rule still governs **production release**. See
`docs/track-b-parallel-execution.md`; the AI-0 audit was re-verified against Phase 4F in `docs/track-b-baseline-audit.md` (it was based
on Phase 4D.1). AI-1 is documented in `CHECKPOINT_AI1.md`.

