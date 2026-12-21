# Phase 9 owner decisions

Nothing here was decided on the owner's behalf and no policy was invented. Until a decision is made the **safe default** applies, and the table says
whether the open decision **blocks release**. "Current behavior" was checked against the Phase 8 source; nothing was changed in Phase 9 for any of these.

## A. Customer Support decisions carried over from Phase 8

| # | Decision | Current behaviour | Technical implications | Recommended safe default | Information needed from the owner | Blocks release? |
|---|---|---|---|---|---|---|
| 1 | **Retention duration** | Conversations and messages are kept forever. A database trigger (`BEFORE UPDATE`) makes a message's content, sender, role, timestamp, conversation, sequence and idempotency fields immutable; only read state may change. It does **not** block DELETE: rows are removed only by foreign-key cascade. | Table growth is small (millions of rows are fine, see perf review). Retention interacts with backup retention. | Keep everything until a policy exists. Revisit at 12-24 months or if storage matters. | Legal/regulatory minimum and maximum (e.g. consumer-protection or tax rules for the market), business need. | **No** (storage is not a risk yet); **yes** if the owner has a legal retention duty at launch |
| 2 | **Deletion vs anonymization** | No deletion feature. At the database level deleting a **customer** cascades to their conversations and messages (`ON DELETE CASCADE`); deleting a **staff** user who ever authored a message is **blocked** (`SupportMessage.senderId` is `ON DELETE RESTRICT`), so demote/deactivate staff instead of deleting them; deleting an order only nulls `relatedOrderId`. | Deleting a customer erases their support history together with the account; anonymizing (replace identity, keep content) is blocked by the immutability trigger for content/sender fields, so it needs a controlled maintenance routine that is designed with that trigger in mind (the trigger would have to be bypassed or the routine would work by replacing the row set). | Anonymize on request/expiry (keep the conversation shell, null the identity link, blank the content) rather than hard-delete. A **dry-run report first** (see proposal below). | Which is legally required; whether content must be erasable or may be retained de-identified. | No, unless an erasure request arrives before it exists (then handle manually, case by case) |
| 3 | **Erasure and legal hold** | None. | A hold flag per conversation/customer would need a column and every purge path to honour it. | No automated erasure; handle requests manually with an owner-approved checklist; add a hold flag together with any purge job, never separately. | Process for erasure requests, who may place a hold, how long it lasts. | No (manual process), **yes** if you will accept erasure requests at launch without one |
| 4 | **Auto-close RESOLVED conversations** | A `RESOLVED` conversation stays `RESOLVED` until someone acts; a customer reply re-opens it. | A scheduled job would need a safe window, idempotency and a customer notification. | **Do not auto-close.** | Preferred window (e.g. 7/14 days), whether to notify the customer. | No |
| 5 | **Per-administrator read state** | One shared cursor for all admins (`adminReadSeq`): when any admin opens a thread it is read for everyone. | Per-admin state needs a join table and changes inbox queries/badges. | Keep the shared inbox for a small team. | Team size and whether admins work separate queues. | No |
| 6 | **Assignment** | None; shared queue. | Needs an `assigneeId`, filters, audit events, notification rules. | Keep none until the team is >2 people. | Whether conversations are owned by a person. | No |
| 7 | **Max active conversations per customer** | Unlimited, rate-limited by creation rate (per process, see security review §8). | A cap is a product/policy choice; a low cap frustrates real customers, no cap invites spam. | **No arbitrary cap.** Watch the queue; add a cap (e.g. 3-5 open) only with owner approval. | Acceptable cap and what a customer sees at the limit. | No |
| 8 | **Internal notes** | None. | An internal-note type must be **impossible to render to the customer** (separate table or hard type check, not a flag); a leak is serious. | Do not add until needed, and then in a separate table. | Whether staff need private notes. | No |
| 9 | **Attachments** | None. | Needs upload limits, malware scanning, private storage, signed URLs, retention, and a CSP/`img-src` change. | Not before a scanning/storage design is approved. | Need, size/type limits, storage provider and cost. | No |
| 10 | **External e-mail reply channel** | None; in-app only. | Inbound parsing, spoofing/DKIM, quoting/PII, outbound cost, bounce handling, and (for reliability) an **outbox** (see below). | Stay in-app until volume demands it. | Provider choice, budget, brand domain. | No |
| 11 | **Human hand-off for a future AI assistant** | Not present: Support has no AI relation and the Phase 8 design states Intelligence has no access to support conversations; AI text must never be stored as an administrator message. | A hand-off needs an explicit, separate design: consent, what the AI may see, a distinct `senderRole`, audit trail. | Do not implement. | The policy, after Track C is integrated. | No (feature does not exist) |

### Data-retention dry-run proposal (not implemented, nothing deleted)
A read-only operator query that lists conversations that **would** be affected under a proposed rule, with counts only and no content, for owner review:
```sql
-- Dry run only: how many CLOSED conversations had no activity for more than :retention_days?
SELECT status, count(*) AS conversations, min("lastMessageAt") AS oldest, max("lastMessageAt") AS newest
FROM "SupportConversation"
WHERE status = 'CLOSED' AND "lastMessageAt" < now() - make_interval(days => :retention_days)
GROUP BY status;
```
Any real purge/anonymize job must (a) take a verified backup first, (b) run in a transaction with a row limit, (c) honour a legal-hold flag, (d) write an audit event per batch, (e) be an explicit operator command, never a cron the app starts by itself, and (f) be rehearsed on a disposable copy as the rollback was in Phase 9.

## B. New decisions surfaced by Phase 9

| # | Decision | Why it matters (evidence) | Safe default | Blocks release? |
|---|---|---|---|---|
| 12 | **Deployment topology** (single instance, containers, or serverless) | Every rate limiter is per-process memory and fails open above 50,000 keys (security review §8). On serverless the limits are largely ineffective. | Treat login/Support limits as best-effort; put a WAF/edge rate limit in front; build the PostgreSQL limiter before scaling out. | **Yes, if serverless or >1 instance**: choose before launch |
| 13 | **Paymob sandbox run** (credentials, merchant access) | No real-provider payment evidence exists; all tests use self-signed callbacks. | Launch with **COD only** (`PAYMENT_PROVIDER=COD`). | **Yes for online payments**, no for COD |
| 14 | **Google Maps API key and restrictions** | Maps flows are verified only in the no-key fallback and with mocks. `img-src https:` could not be narrowed without a live run. | Leave the key unset (fallback) until tested; restrict by HTTP referrer and API list. | No (fallback works) |
| 15 | **Expected catalog size** | Price-sorted public pages cost O(products) memory/CPU and are un-rate-limited (perf review P1): 440-650 ms at 20,000 products, collapsing under concurrency. | Fine below ~5,000 products; otherwise schedule the SQL-ordering fix. | No for a small catalog |
| 16 | **Drop the two redundant Cart indexes?** | `Cart_userId_idx` and `Cart_sessionCartId_idx` duplicate the unique indexes. | Keep them (declared in the schema); consider dropping after `pg_stat_user_indexes.idx_scan` shows 0 over a business cycle, via a reviewed migration. | No |
| 17 | **Prisma upgrade** (7.9.1 → 7.10.x) and moving `prisma`/`shadcn` to `devDependencies` | 4 High + 4 Moderate advisories remain, all CLI/dev-tool with no application execution path. | Do it on a machine that can download the official engine, with `migrate deploy`/`diff` re-run. | No |
| 18 | **Session lifetime** (30 days today) and admin re-authentication | Long-lived admin sessions enlarge the impact of a stolen cookie. | Keep; consider shorter admin sessions. | No |
| 19 | **HSTS `preload`** | The header already says `preload`. Submitting to the browser preload list is hard to undo and covers all subdomains. | Do not submit until every subdomain is permanently HTTPS. | No |
| 20 | **Monitoring/alerting budget** | No external monitoring exists; `scripts/ops-health-queries.sql` and log search are the only signals. | Use platform logs + the SQL script on a schedule. | No, but strongly advised before taking payments |
| 21 | **Backup provider/retention** | Procedure rehearsed on disposable data; no schedule exists. | Proposal in operational readiness §3. | **Yes**: have a tested backup before taking real orders |
| 22 | **Notification outbox / e-mail-SMS** | In-transaction in-app notifications are correct today (security review §9). An outbox is only justified once external delivery exists. | None until a channel is chosen. | No |
