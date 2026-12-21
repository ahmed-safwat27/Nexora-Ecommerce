# Admin Core (Commerce Phase 6)

Phase 6 hardens the admin area that already existed and adds payment reconciliation and administrator-recorded refunds. It does
**not** rebuild what worked: the routes, the design system, the Server Action pattern and the single `ADMIN` role are unchanged.
Payment reconciliation and refund recording have their own document: [`payment-reconciliation.md`](payment-reconciliation.md).

Baseline: `Nexora_PHASE5_1_checkpoint.zip` (SHA-256 `7f8ad6945e9a7f41cd4ad89010048e8dc0ce6f9225301610d912abc64c255777`), Git tag
`phase5.1-baseline`, branch `track-a/phase-6-admin-core`.

## 1. Structure

| Area | Routes (`app/(root)/admin/...`) | Services / actions |
| --- | --- | --- |
| Dashboard | `page.tsx` | `lib/admin/financial-metrics.ts` |
| Products, categories | `products/*`, `categories` | `lib/actions/admin.actions.ts` |
| Coupons, inventory, COD collection | `coupons`, `inventory`, orders | `lib/actions/admin-operations.actions.ts` |
| Customers | `customers` | read-only |
| Orders | `orders`, `orders/[id]` | `lib/actions/admin.actions.ts` (status change, cancellation) |
| Payments | `payments`, `payments/[id]` | `lib/admin/payment-admin.ts`, `lib/payments/recorded-refunds.ts` |
| Payment reconciliation | `payments/reconciliation`, `payments/reconciliation/[id]` | `lib/admin/reconciliation-admin.ts`, `lib/actions/reconciliation.actions.ts` |
| Support (not touched; Phase 8) | `support/*` | unchanged |

Shared Phase 6 building blocks:

- `lib/admin/authz.ts`: the only code that decides whether somebody is an administrator (section 2).
- `lib/admin/audit.ts`: the audit helper and the closed list of audit actions (section 3).
- `lib/admin/filters.ts`: validated `page`, search, enum and date-range parameters for list pages. Unknown enum values and
  malformed dates fall back to "no filter" instead of reaching a query.

## 2. Authorization pattern

The role model is still one `ADMIN` string. There is no granular RBAC in Phase 6. The extension point is deliberate and small:
`getAdminActorId()`, `assertAdminInTransaction()` and `withAdminTransaction()` are the only places a future permission model
(the AI approval gate needs one) has to replace.

1. **Pages.** Every admin page calls `requireAdminPage()` (`lib/admin-guard.ts`) before touching data. The admin layout also
   checks, but Next.js renders a page in parallel with its layout, so a layout check alone does not stop queries running.
   Signed-out visitors are redirected to sign-in; signed-in customers get `notFound()`.
2. **Server Actions.** Every action starts with `getAdminActorId()`, which re-reads `User.role` from the database. The session
   role is never authoritative, so a demoted or deleted administrator loses access immediately even with a valid session.
3. **Authorize before validating.** The administrator check runs before Zod parsing and before any read, so an anonymous caller
   cannot probe validation behaviour. (A mutation test covers this; see the checkpoint report.)
4. **In-transaction recheck for mutations.** Financial and stock mutations run inside `withAdminTransaction` /
   `assertAdminInTransaction`, which re-reads the role with `SELECT ... FOR SHARE`. A demotion that commits first refuses the
   mutation; a demotion that arrives later has to wait for the transaction.
5. **No client-supplied identity.** Actor id, role and user id are never form fields and never authorize anything. The actor id
   written to the audit trail comes from step 2.
6. **Errors.** Actions return localized, generic messages. Database errors, constraint names and stack traces are not shown.

## 3. Audit requirements

Every successful sensitive admin mutation writes exactly one `AdminAuditEvent` (the table existed since Phase 5; no schema
change) through `recordAdminAudit(tx, ...)` **on the same transaction client as the mutation**. If the audit insert fails, the
mutation rolls back; there is no unaudited change. This is tested with a database trigger that makes the insert fail.

Closed list of actions (`ADMIN_AUDIT_ACTIONS`):

`product.created`, `product.updated`, `product.archived`, `product.deleted` (reserved; hard deletion of a product with
ledger or order history is refused, so it is not written today), `category.created`, `category.updated`, `category.archived`,
`coupon.created`, `coupon.updated`, `inventory.adjusted`, `order.status_changed`, `payment.cod_collected`,
`payment.refund_recorded`, `payment.status_changed_by_refund`, `reconciliation.case_status_changed`,
`reconciliation.case_linked`, `reconciliation.case_resolved`, `reconciliation.case_dismissed`.

Metadata is small, flat and JSON-safe. `sanitizeAuditMetadata` drops any key that looks sensitive (secret, HMAC, token,
password, authorization, credential, payload, raw body, body, address, phone, email, card, PAN) and bounds every string to 500
characters. Audit metadata never carries raw callback bodies, secrets, full addresses or customer contact data.

Not audited: reconciliation cases created by the system when a callback is stored (there is no human actor; the case row and its
`createdAt` are the record), and reads.

## 4. Dashboard metric definitions

Source: `lib/admin/financial-metrics.ts` (the definitions below are the code's own comment, repeated). The window is
`[from, toExclusive)` in **UTC days**; the default range is 90 days. Money is aggregated **per currency** and never added across
currencies: the store currency (EGP) fills the cards and any other currency is listed separately.

| Metric | Exact definition | Source |
| --- | --- | --- |
| Gross order value | Σ `Order.totalPrice` of orders created in the window whose status is not `CANCELLED`. Value of orders placed, **not** money received. | `Order` |
| Collected revenue | Σ `Payment.amount` where status is `PAID`, `PARTIALLY_REFUNDED` or `REFUNDED` and `paidAt` is in the window. The cohort is fixed by collection date; a later refund does not move a payment to another day. | `Payment` |
| Recorded refunds | Σ `PaymentRefundRecord.amount` linked to **that same set of payments**. Only administrator-recorded refunds count. A `REFUND_REPORTED` callback or an open case is never subtracted. | `PaymentRefundRecord` |
| Net collected | Collected − Recorded refunds, clamped at 0. A fully refunded payment nets to 0. | derived |
| Pending COD value | Σ `Payment.amount` of COD payments still `PENDING` created in the window. Shown apart from collected revenue because the cash has not been received. | `Payment` |
| Orders | Count of the orders in Gross order value. | `Order` |
| Average order value | Gross order value ÷ Orders, integer cents, rounded. | derived |
| New customers | Users with role `CUSTOMER` created in the window. | `User` |
| Low / out of stock | Active variants with stock ≤ 5 (`LOW_STOCK_THRESHOLD`) / = 0. Current state, not windowed. | `ProductVariant` |
| Open reconciliation cases | Cases in `OPEN` or `UNDER_REVIEW`. Current state, not windowed. | `PaymentReconciliationCase` |

There is **no cost, margin or profit metric**. The dashboard says so in its formula note; adding one needs a product cost model
that does not exist. Amounts are integer cents in memory (`moneyToCents`) and `Decimal(12,2)` in the database.

## 5. Phase 6 hardening of existing areas (audit matrix summary)

The baseline audit found each area present and working. The changes are the deficiencies below; nothing was rebuilt.

| Area | Existing at baseline | Deficiency found | Phase 6 change |
| --- | --- | --- | --- |
| Dashboard | Revenue by paid payments, orders, customers, stock cards | Revenue ignored refunds; one currency assumed; no definitions shown | `getFinancialMetrics`, per-currency, refund-aware, definitions on the page, open-cases card |
| Products | Create/update/archive/delete, variants | New products not audited; initial stock had no ledger entry; delete of ledgered product would hit a raw FK error | `product.created` audit; initial stock written as a `RESTOCK` ledger entry (also for variants added later); delete keeps the product on `P2003` |
| Categories | CRUD | Create not audited | `category.created` audit |
| Coupons | Create/update with limits | Authorization/audit pattern inline | Shared authz + audit helper; in-transaction recheck |
| Customers | Read-only list | none material | unchanged |
| Inventory | Adjustments with ledger | Authorization/audit pattern inline | Shared authz + audit helper; in-transaction recheck; concurrency test |
| Orders | Status change, cancellation, filters | Cancel guard only looked at the newest payment; payment-status filter cast with `as never`; unbounded `items` select | Guard blocks if **any** payment is `AUTHORIZED`/`PAID`/`PARTIALLY_REFUNDED`; filter validated against the enum; bounded select |
| Payments | List of a few statuses | Not all statuses; no refund visibility; no detail page | All seven statuses, provider/currency/range/search filters, recorded and remaining refund columns, detail page |
| Payment reconciliation | Log-only (`commerce.payment.reconciliation_required`) | Authenticated-but-not-applied callbacks left no durable record | Durable cases, manual review workflow, refund recording (see `payment-reconciliation.md`) |
| Admin authorization | `requireAdminPage`, role string check | Not uniform; no in-transaction recheck | `lib/admin/authz.ts` used by every admin action |
| Admin audit trail | `AdminAuditEvent` table, partial use | Not written in the same transaction everywhere; no metadata sanitization | `lib/admin/audit.ts`; same-transaction writes; sanitization |

## 6. Known limitations

- Single `ADMIN` role; no per-action permissions, no two-person approval for refunds.
- No admin UI to browse the audit trail (a read-only activity page was considered and deliberately deferred; the table is
  queryable and shown per case on the reconciliation case page).
- The admin shell sidebar makes every admin page overflow horizontally on narrow phones. This is identical on pages Phase 6
  did not touch and was left alone.
- A customer visiting an admin URL receives `notFound()` content streamed with HTTP 200 (existing behaviour of the layout
  pattern); no data is rendered.
- Search is `contains`, case-insensitive, with no trigram index; fine for current sizes.

## 7. Dependencies on later phases

- **Phase 7 (Notifications):** may add a notification when a reconciliation case opens. Phase 6 adds the case and an open-count
  but sends nothing.
- **Phase 8 (Customer Support):** may link support conversations to cases and orders. Phase 6 does not touch support.
- **Phase 9 (QA/production readiness):** real Paymob sandbox evidence, mobile admin shell, load testing, monitoring alerts.
- **AI track:** the authorization functions above are the place a permission model and human-approval gate attach.
