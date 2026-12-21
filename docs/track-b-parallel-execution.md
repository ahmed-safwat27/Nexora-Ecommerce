# Track B parallel execution: ownership, gates, branches and merge rules

Status: **approved by the project owner** (Track B brief, AI-1). This document records that decision and the rules that make it
safe. It supersedes the earlier AI-0 rule that prohibited any AI implementation before Commerce Phase 9, **for development only**;
the production-readiness requirements stay in force (section 4). Historical AI-0 text is preserved and annotated, not rewritten.

## 1. The decision

Nexora has two independently developed tracks.

| Track | Scope | Starts from | Working copy |
| --- | --- | --- | --- |
| **A: Commerce Core** | Phase 5 Paymob, 6 Admin Core, 7 Notifications, 8 Customer Support, 9 QA & Production Readiness | Phase 4F (complete) | Track A's own working directory and repository |
| **B: Nexora Intelligence** | AI-1 to AI-8 | the **same** Phase 4F checkpoint (`Nexora_PHASE4F_checkpoint.zip`, SHA-256 `5edd113c…e435fe2`) | an isolated copy; branch `track-b/ai-1-foundation` |
| **C: Integration** | final unified integration and platform-wide validation | the completed outputs of A and B | created when A and B are complete |

Track B never overwrites, replaces or modifies Track A's working copy. No Track B ZIP is ever overlaid on Track A's directory.
No merge, and no production release, happens until Track A **and** Track B are complete. Track C performs the integration.

## 2. Ownership boundaries

**Track B owns** (may create and change): `lib/intelligence/**`, `components/intelligence/**`, `app/api/ai/**`,
`app/(root)/account/assistant/**`, `app/(root)/admin/assistant/**`, `scripts/ai-*.ts`, `tests/intelligence-*.test.ts`,
`tests/helpers/intelligence.ts`, `tests/integration/intelligence-db.test.ts`, `tests/integration/ai-schema-parity.test.ts`,
the four AI models/four AI enums and the AI migrations, the `NEXORA_AI_*` section of `.env.example`, and the AI docs.

**Track A owns** everything else: checkout, orders, payments, Paymob, pricing, cart, inventory, addresses, support, notifications,
admin pages and actions, auth, `lib/env.ts`, `lib/rate-limit.ts`, `proxy.ts`, `lib/auth-utils.ts`, i18n dictionaries, and every
existing migration.

**Shared files edited by Track B (exhaustive for AI-1)**, each a small, additive, easily merged change:

| File | Change | Merge risk |
| --- | --- | --- |
| `prisma/schema.prisma` | one line in `model User` (`aiConversations AiConversation[]`, a back-relation with no column) and the AI block appended at the end of the file | low: a text conflict in `User` is resolved by keeping both sides' lines; the AI block is at the end |
| `.env.example` | a `NEXORA_AI_*` section inserted before the testing section | low: keep both sections |
| `package.json` / lockfile | **unchanged** (no new dependency) | none |
| `tests/checkout-4e-guards.test.ts`, `tests/integration/address-migration-db.test.ts`, `tests/integration/address-rollout-db.test.ts` | **test-only.** Three existing tests hard-coded "Phase 4D is the newest migration", which breaks on *any* later migration (Track A's Phase 5 would break them too). The two DB tests now assert the 4D migration is *present* (they already apply only earlier migrations, then 4D); the 4E guard keeps its intent as an explicit allow-list of later-phase migrations (`LATER_PHASE_MIGRATIONS`). Each later migration, from either track, adds its own entry | medium: both tracks append to one array; the merge conflict is trivial, but the 4E guard **must** list both tracks' migrations at integration |
| `docs/roadmap.md`, `docs/nexora-intelligence.md`, `docs/architecture.md`, `docs/release-readiness.md`, `README.md`, `CHECKPOINT_AI0.md` | dated amendments (section 8) | low: documentation only |

Track B deliberately did **not** edit `lib/env.ts`, `lib/rate-limit.ts` (`RATE_LIMITS`), the i18n dictionaries, `proxy.ts` or
`lib/auth-utils.ts`, because those are the files Phases 5, 7 and 8 are most likely to change. AI-1 carries its own validated
configuration, limits and strings. A guard test (`tests/intelligence-guards.test.ts`) fails if `NEXORA_AI` appears in `lib/env.ts` or
`lib/rate-limit.ts`, or if any Commerce module imports the Intelligence core.

## 3. The Phase 4F baseline

Verified facts, with the baseline audit in `docs/track-b-baseline-audit.md`. In short: 20 tables, 16 migrations, 1000 tests at the
Phase 4F checkpoint (999 here until `SEED_PASSWORD` is set), no `.git` directory in the archive. Track B preserved the archive
unchanged, committed it unmodified as `e2baad3` on `main`, and branched `track-b/ai-1-foundation` from it.

## 4. Two gates: development and production

| Gate | Question | Status |
| --- | --- | --- |
| **Development gate** | May Track B write and test AI code now? | **Open.** Approved by the owner; this document records it |
| **Production gate** | May any AI functionality be reachable by real users in production? | **Closed.** All of section 4.1 must pass |

### 4.1 Production gate (unchanged requirements, now attached to release, not to development)

1. Track A **and** Track B complete, merged by Track C, and Track C's platform-wide validation passed.
2. Commerce Core Phase 9 complete (QA and production readiness).
3. A real model provider approved by the owner, its adapter implemented, and the data-handling terms accepted (the evaluation is in
   `docs/nexora-intelligence-provider-evaluation.md`; AI-1 selects nothing).
4. Production rate limiting: a shared store if more than one instance runs (`lib/rate-limit.ts` is per instance; AI-1's persisted
   daily quotas are shared but the per-minute limiter is not).
5. A retention scheduler running `scripts/ai-purge-expired.ts` (no scheduler exists in Nexora today).
6. The adversarial suites of AI-8 (prompt injection, isolation, retention) re-run against the real provider.
7. Permission model decision (ADR-AI-007) before Admin AI reads restricted data.
8. The full gate (`test`, `lint`, `tsc`, `prisma validate`, `build`) and the PostgreSQL integration suite pass on the merged tree.
9. All `NEXORA_AI_*` flags stay `false` in production until the owner switches a surface on deliberately.

AI-1 does **not** satisfy items 1 to 8 and must not be described as production-ready.

## 5. Branch and checkpoint rules

- Track B work happens only on `track-b/*` branches in the Track B repository. AI-1: `track-b/ai-1-foundation`, cut from the unmodified
  baseline commit. Later AI phases branch from the previous Track B checkpoint, never from Track A's tree.
- Every phase produces a complete checkpoint ZIP (`Nexora_TRACKB_AI<n>_checkpoint.zip`) and a `CHECKPOINT_AI<n>.md`. Checkpoints exclude
  `node_modules`, `.next`, build output, real `.env` files, secrets and database dumps. Earlier checkpoints are never altered.
- Track B does not merge into Track A, and Track A does not merge into Track B, before Track C. If Track B needs a Track A change
  (for example a Phase 5 refund field for AI-3), it records the dependency here and builds on what exists, never on an assumed field.
- Track C integrates by merging **branches** (or applying patches), never by overlaying archives.

## 6. Database migration ownership and merge precautions

- **Track B owns only AI migrations.** AI-1 added one: `prisma/migrations/20261205090000_ai_foundation/` (create-only: 4 enums, 3 tables, 7
  indexes, 3 foreign keys, 5 CHECK constraints; nothing altered or dropped in an existing table). Rollback is documented in the migration header.
- **AI-1.1** added a second AI migration, `prisma/migrations/20261206090000_ai_quota_reservations/` (one new table with two indexes, plus a backfill that only reads `AiUsageRecord` and only inserts into the new table; no foreign key, so it adds **no coupling** to any Commerce table). Its header documents ordering and rollback (`DROP TABLE "AiQuotaReservation"`). It must sort after `20261205090000_ai_foundation`; the 4E guard's `LATER_PHASE_MIGRATIONS` allow-list lists both.
- **No applied migration is ever edited.** Guard: `tests/intelligence-guards.test.ts` pins the SHA-256 of all 16 Phase 4F migrations and, since AI-1.1, of the AI-1 migration.
- Track A's migrations are Track A's. Neither track may reorder, rename or squash the other's.
- **Timestamps.** Prisma applies migrations in directory-name order. AI migrations use their own timestamps. If, at integration, any Track A migration
  sorts *before* an AI migration that Track A's databases have not applied, nothing needs to change; if a Track B migration would sort before
  one already applied on a shared database, Track C renames the (not yet applied) Track B directory so it sorts last. Renaming is allowed
  **only** while the migration has been applied nowhere shared.
- **Precondition for the merged history:** apply every migration in order to an empty database, run `prisma migrate diff` from the migrated database
  to the merged `schema.prisma` and require an empty diff, and run `tests/integration/ai-schema-parity.test.ts`. The five CHECK constraints are not
  expressible in Prisma; a regenerated migration must preserve them (they are listed in the schema comment above the AI models).
- **The one coupling:** `AiConversation.userId` has a foreign key to `User(id)`. If Track A ever changes the `User` primary key type or table name,
  the AI migration needs the same change. This is the only link from AI storage to a Commerce table.
- AI-1 never assumes a Track A model or field exists. It reads no Commerce table at all.

## 7. Dependencies between AI phases and Commerce phases

| AI phase | Needs from Commerce | Notes |
| --- | --- | --- |
| AI-1 (done) | nothing beyond Phase 4F | owns its tables; ships a harmless sample tool |
| AI-2 Customer Intelligence | Phase 4F catalog and own-order services; policy content (owner) | order tools should consume Phase 5 payment states once they exist |
| AI-3 Admin Intelligence | metric definitions approved; Phase 5 refund semantics; Phase 6 Admin Core | cannot define "net sales" before refunds exist |
| AI-4 Smart Purchasing | cost, supplier, lead time, MOQ (Phase 6 decision) | blocked by schema decisions |
| AI-5 Market Intelligence | none from Commerce | external-content defenses |
| AI-6 Controlled Actions | permission model finer than `ADMIN`; Phase 6 audit and admin actions | writes only via existing admin services |
| AI-7 Proactive | Phase 7 notification mechanism; job runner decision | |
| AI-8 Production Readiness | Phase 9 outputs; Track C validation | |

## 8. Documents amended for this decision (history preserved)

Each amendment is dated 2026-12-05, labelled, and sits next to the original text, which is kept: `docs/roadmap.md` (new section 0 and a
note on gate G0), `docs/nexora-intelligence.md` (ADR-AI-012 status note and new section 13), `docs/architecture.md`, `README.md`,
`docs/release-readiness.md` and `CHECKPOINT_AI0.md` (an addendum; the AI-0 findings are untouched).

## 9. Final integration and Track C

1. Track A completes Phase 9. Track B completes the AI phases the owner approves (AI-1 to AI-8, each with its own checkpoint).
2. **Integration** (Track C): merge branches; resolve the shared-file conflicts listed in section 2; verify the migration history (section 6).
3. **Validation** (Track C), on the merged tree: the full automated gate; the PostgreSQL integration suite including both tracks' tests;
   browser and visual QA deferred from Phase 9; the AI-8 adversarial and isolation suites; an end-to-end rehearsal with a real provider in
   a non-production environment; the rollout and rollback rehearsal for the combined migration history.
4. Only then may the owner open the production gate.

---

## Amendment 2026-12-15: AI-2 and Track A (history above preserved)

AI-2 touched no Commerce production file. Files outside Track B that changed: `tests/checkout-4e-guards.test.ts` (one allow-list line for the new migration; Track A phases append to the same list, so merging needs both entries) and shared
test helpers. Documented dependencies for the integration phase: AI2-T1 (proxy allow-list for three exact paths), AI2-T2 (one shared catalog visibility rule), AI2-T3 (the allow-list above), AI2-T4 (migration ordering). Migration owner: Track B
(`20261213090000_ai_anonymous_sessions`, additive only).
