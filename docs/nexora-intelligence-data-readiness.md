# Nexora Intelligence: data readiness and metric definitions (AI-0)

Companion to `docs/nexora-intelligence.md` (architecture) and `docs/roadmap.md` (phase order). **No schema or code was
changed to produce this document.** Every row is based on the Prisma schema, migrations and services at the Phase 4D.1
checkpoint. No production data was read, so anything about data volume, history depth or data quality is **unverified**.

Legend: **Confirmed** = read in the schema or code (path given). **Assumption** = reasoned, not proven. **Recommendation** =
AI-0 proposal. "Fix type" says what closing a gap needs: *schema* (new model or column through a reviewed forward migration),
*service* (new or extracted backend code, no schema), *rule* (a business decision or definition, no code).

## 1. Audited models (Confirmed)

| Model | Fields relevant to AI | Notes |
| --- | --- | --- |
| `Product` | name, slug, shortDescription, brand, description, price, compareAtPrice, rating, numReviews, isFeatured, status (DRAFT/ACTIVE/ARCHIVED), categoryId | `rating` and `numReviews` have defaults but no review model feeds them |
| `Category` | name, slug, description, status | |
| `ProductVariant` | sku (unique), name, size, color, price, compareAtPrice, stock, status, isDefault | the unit of sale and of stock; the only structured attributes are size and color |
| `ProductImage` | url, altText, position | |
| `User` | name, email, role (**string**, default `"USER"`), address (legacy JSON), createdAt | no consent, segment or marketing fields |
| `Address` | label, fullName, address, city, postalCode, country, phone, latitude, longitude, formattedAddress, placeId, isDefault | personal data; owned by `userId` |
| `Cart` | userId or sessionCartId, items (JSON), item/shipping/tax/discount/total prices, couponCode, version | |
| `Order` | orderNumber, userId, shippingAddress (JSON snapshot), paymentMethod, shippingMethod (`STANDARD` only), currency, subtotal, discountPrice, shippingPrice, taxPrice, totalPrice, couponCode, status, deliveredAt, cancelledAt, createdAt | unique `(userId, checkoutKey)` |
| `OrderItem` | productId, categoryId, categoryName, variantId, sku, productName, variantName, unitPrice, quantity, lineTotal | immutable snapshot; **no cost and no per-line discount** |
| `Payment` | provider (COD/STRIPE/PAYMOB), method, status, amount, currency, providerPaymentId, paidAt, failureReason | |
| `PaymentEvent` | provider, providerEventId, eventType, processedAt | webhook idempotency record |
| `Coupon` | code, type (PERCENTAGE/FIXED), value, minimumSubtotal, startsAt, expiresAt, usageLimit, usedCount, isActive | |
| `InventoryTransaction` | variantId, actorId, adjustment, stockBefore, stockAfter, reason (RESTOCK/DAMAGE/CORRECTION/RETURN/MANUAL_ADJUSTMENT/SALE), note, createdAt | append-only ledger |
| `AdminAuditEvent` | actorId, action, resourceType, resourceId, metadata (JSON), createdAt | |
| `Notification` | userId (admin recipient), orderId, type (`NEW_ORDER` only), title, message, isRead | |
| `SupportConversation` / `SupportMessage` | one conversation per customer; senderRole `CUSTOMER` or `ADMIN`; content max 2,000 chars | human support only |

**Confirmed absent** (searched schema and code, no match): any supplier, purchase order, product cost or margin field, incoming
stock, reservation, refund record, review, wishlist, AI conversation, usage or cost record, embedding or vector column, search
index (no trigram or full-text index in any migration), scheduled job, permission table.

## 2. Reusable functionality (Confirmed)

| Existing | Where | Reuse for AI |
| --- | --- | --- |
| Authoritative money and checkout rules (integer cents, shipping EGP 75, free from EGP 1,500 after discounts, tax zero) | `lib/commerce/money.ts`, `lib/commerce/checkout.ts` | Customer AI policy and price answers must call these, never restate them |
| Order status transitions and cancellation rules | `lib/order-utils.ts`, `lib/actions/admin.actions.ts` | explain status; never reimplemented |
| Stock mutation with ledger (`deductVariantStock` on order creation with reason `SALE`; `restoreVariantStock` on cancellation with reason `RETURN`; admin adjustments) | `lib/admin/inventory.ts`, `lib/actions/order.actions.ts`, `lib/actions/admin.actions.ts` | inventory tools read stock and ledger; AI-6 execution goes through these |
| Admin dashboard aggregates and range helper (1, 7, 30, 90 days from UTC midnight) | `app/(root)/admin/page.tsx`, `lib/admin/analytics.ts` | starting point for AI-3 services (queries are inline in the page today) |
| Owner-scoped order read | `app/(root)/order/[id]/page.tsx` | pattern for the customer order tool |
| DB-backed admin role check | `lib/admin-guard.ts`, `lib/auth-utils.ts` | principal derivation for Admin AI |
| Audit events | `AdminAuditEvent`; actions written today: `category.archived`, `category.updated`, `inventory.adjusted`, `order.status_changed`, `payment.cod_collected`, `product.archived`, `product.deleted`, `product.updated` | AI-6 audit trail extends this |
| Rate limiter with named configurations | `lib/rate-limit.ts` | shape for AI quotas; storage must change |
| Safe failure logging | `lib/observability.ts` | AI error events |
| Arabic/English dictionaries and locale handling | `lib/i18n.ts`, `lib/i18n-dictionaries/`, `app/api/locale/route.ts` | language of replies |
| Validated server environment | `lib/env.ts` | pattern for provider configuration |
| Catalog queries and search | `lib/catalog-query.ts`, `lib/actions/product.actions.ts` | public catalog tools |

## 3. Data-readiness matrix

"Sufficient" refers to what the stated AI capability needs; "Needed by" is the first AI phase that depends on it.

### 3.1 Customer-facing

| ID | Capability | Existing | Sufficient? | Missing | Needed by | Fix type |
| --- | --- | --- | --- | --- | --- | --- |
| C1 | Product facts and specifications | Product name, brands, descriptions, category, variant size and color, SKU, images with alt text | Partly. Enough to describe and list; not enough for specification-based comparison | structured attributes (materials, dimensions, compatibility); a product description is free text | AI-2 | rule first (which attributes matter), then schema or structured content |
| C2 | Search with aliases, typo tolerance, semantic matching | case-insensitive `contains` over name, description, brand, category, SKU; no search index | No for aliases and typos; semantic not justified yet | alias source (e.g. Arabic/English synonyms, transliteration), a measured failure set | AI-2 | service (ranking, normalization) first; schema only if aliases are stored; embeddings only if measured gaps justify (ADR-AI-009) |
| C3 | Availability and price | variant `stock`, `status`, `price`, `compareAtPrice`; Product `price` is a listing aggregate | Yes | none | AI-2 | none |
| C4 | Store policy and delivery questions | shipping price and free-shipping threshold (constants), COD and online payment methods, single shipping method | Partly | return/refund policy, delivery times, coverage, support hours: **no such content was found** in the English dictionary or docs searched | AI-2 | rule (owner supplies policy content) then content storage |
| C5 | Customer's own order status | `Order`, `OrderItem`, `Payment`, status, deliveredAt, cancelledAt; owner-scoped read pattern | Yes for status and contents; no shipment tracking | carrier and tracking data; there is no `shippedAt` timestamp | AI-2 | service (reusable owner-scoped read) |
| C6 | Current page / user context | session user and role; locale cookie | Yes if passed as identifiers | nothing stored today; page context is not persisted | AI-1 | service |
| C7 | Reviews and ratings as evidence | `Product.rating`, `numReviews` columns | No: no review model, values are never populated | reviews | AI-2 (optional) | schema, only if reviews become a product feature |
| C8 | Arabic and English, RTL | full dictionaries; direction handling in the layout | Yes for the interface | tested Arabic AI quality | AI-1 / AI-2 | evaluation set |

### 3.2 Admin and business

| ID | Capability | Existing | Sufficient? | Missing | Needed by | Fix type |
| --- | --- | --- | --- | --- | --- | --- |
| A1 | Sales and revenue | `Order` totals and status, `OrderItem` snapshots, `Payment` amount/status/paidAt; dashboard aggregates | Yes for gross order value, order counts, AOV, top products, collected revenue | agreed names for "gross sales", "net sales", "revenue" (section 4) | AI-3 | rule, then service extraction |
| A2 | Discounts | `Order.discountPrice`, `couponCode`, `Coupon` rules and `usedCount` | Yes at order level | per-line discount allocation (needed for per-product margin) | AI-3 | rule (allocation method), service |
| A3 | Refunds and cancellations | `OrderStatus.CANCELLED`, `cancelledAt`; `PaymentStatus` has `REFUNDED` and `PARTIALLY_REFUNDED`; cancellation is blocked for authorized/paid payments | Cancellations: yes. **Refunds: no.** The enum values exist but no code path creates them, Paymob refunds are deliberately unsupported, and no refunded amount or time is stored | refund records (amount, reason, time), cancellation reason | AI-3 | schema + service, only if refunds are in scope (Commerce Phase 5/6 decision) |
| A4 | Product cost and margin | none | **No** | cost per variant (and costing method), cost history | AI-3 (profit), AI-4 | schema + rule |
| A5 | Inventory quantity and movement | `ProductVariant.stock`; `InventoryTransaction` with before/after and reason; order creation and cancellation write ledger rows | Yes going forward | confidence in ledger completeness for orders created before the SALE reason was introduced (migration `20261024090000_inventory_reason_sale`): **unverified, depends on production data** | AI-3 | verification against data |
| A6 | Reservations | none as a concept: stock is decremented when the order is created, so committed units are already out of `stock` | Not modeled | a definition of "reserved" (section 4) | AI-3 | rule |
| A7 | Incoming stock | none; `RESTOCK` ledger rows record arrivals but are not linked to a purchase | No | purchase orders / expected deliveries | AI-4 | schema + service |
| A8 | Supplier identity | none | No | supplier entity and product-supplier relation | AI-4 | schema |
| A9 | Purchase history, supplier lead times, minimum order quantities | none | No | purchase orders and lines, lead time and MOQ per supplier or product | AI-4 | schema + rule |
| A10 | Shipping data | `shippingMethod` (`STANDARD` only), `shippingPrice` charged to the customer, `deliveredAt` | Revenue side only | the business's own shipping cost, carrier, tracking, `shippedAt` | AI-3 / AI-4 | schema, only if net profit includes shipping |
| A11 | Payment data | provider, method, status, amount, paidAt, failure reason, webhook event records; COD collection is explicit (`payment.cod_collected`) | Yes for collection analysis | payment gateway fees (needed for net profit) | AI-3 | schema or rule |
| A12 | Order status definition | six statuses with enforced transitions (`lib/order-utils.ts`) | Yes | agreed meaning of "completed sale" (section 4) | AI-3 | rule |
| A13 | Customer insights | `User.createdAt`, orders per user, addresses (city) | Basic counts only | segments, consent, lifetime value definition; finer permissions to restrict who sees which customer data | AI-3 | rule + permission model |
| A14 | Time series and history depth | order timestamps and ledger timestamps; indexed on created time | Structure yes; history depth **unverified** | enough history for trends or forecasts | AI-7 | verification against data |
| A15 | Audit trail | `AdminAuditEvent` for the actions listed in section 2 | Partly: coverage is limited to those actions | audit for AI usage and for any future AI draft | AI-1 / AI-6 | service |

### 3.3 Platform

| ID | Capability | Existing | Sufficient? | Missing | Needed by | Fix type |
| --- | --- | --- | --- | --- | --- | --- |
| P1 | Conversation storage | none for AI; `SupportConversation` is human support, one per customer | No | AI conversation and message storage owned by (principal, assistant) | AI-1 | schema |
| P2 | Usage and cost tracking | none; logging only | No | per-call usage rows, quotas | AI-1 | schema + service |
| P3 | Rate limits | in-memory limiter, per instance, fails open | No for production AI quotas | shared store | AI-1 / G0 | service/infrastructure |
| P4 | Permissions | one role string, `"ADMIN"` or `"USER"` | No for "within authorized permissions" and approvers | a permission model | AI-3 (customer insights), AI-6 | schema + rule |
| P5 | Scheduled work | none | No | job runner | AI-7 | infrastructure |
| P6 | Embeddings or vector search | none | not needed yet | only if C2 evidence justifies it | not before AI-2 evaluation | schema + infrastructure, only if justified |
| P7 | Observability | `lib/observability.ts` stable events, no content | Foundation present | AI-specific events and metrics | AI-1 | service |

## 4. Financial and analytics definitions

Rule for this section: **existing code definitions are quoted as-is and win.** Where the code is silent the term is a **business
decision requiring approval**; the proposal is an AI-0 suggestion, not a fact. AI tools must expose the definition id with
every figure and must not blend terms.

All amounts are in EGP integer cents internally (`lib/commerce/money.ts`); analytics today filter on currency `EGP`.

| Term | Status | Definition | Source / notes |
| --- | --- | --- | --- |
| **Gross order value** (the dashboard's "gross") | **Defined in code** | Sum of `Order.totalPrice` for orders in the date range that are **not** `CANCELLED`, in EGP, by `Order.createdAt` | `app/(root)/admin/page.tsx`. Includes shipping and tax and is **after** coupon discounts, so it is not conventional "gross sales" |
| Order count | Defined in code | count of the same non-cancelled orders | same |
| Average order value | Defined in code | gross order value / order count, 0 when no orders, rounded to cents | `averageOrderValue` in `lib/admin/analytics.ts` |
| **Collected revenue** (the dashboard's revenue) | **Defined in code** | Sum of `Payment.amount` where `status = PAID`, currency EGP, by `Payment.paidAt` in the range | dashboard. For COD, `PAID` happens only on explicit admin collection. Latent quirk: a payment later marked `PARTIALLY_REFUNDED` or `REFUNDED` stops being `PAID` and would drop out entirely rather than be reduced by the refund; no code path does that today |
| Pending COD | Defined in code | payments with status `PENDING`, currency EGP, created in the range | dashboard |
| Top products | Defined in code | ranking of products by units sold, from `OrderItem` quantities | dashboard (exact tie-breaking and range not re-verified in AI-0) |
| Low-stock / out-of-stock | Defined in code | `ACTIVE` variants with `stock` between 1 and 5 / equal to 0; the threshold 5 is hardcoded in the page | dashboard |
| Date ranges | Defined in code | last 1, 7, 30 or 90 days, starting at **UTC** midnight | `analyticsStart`. Decision needed: Egypt business days are not UTC days |
| Discounts | Defined in data | `Order.discountPrice`, coupon-only (percentage or fixed); no per-line allocation, no other discount type | schema; allocation per product is a business decision (A2) |
| **Gross sales** (conventional) | **Needs approval** | Proposed: sum of `Order.subtotal` (merchandise before discounts, excluding shipping and tax) for non-cancelled orders | not defined in code; do not label gross order value as "gross sales" |
| **Net sales** | **Needs approval** | Proposed: gross sales minus discounts minus refunds (merchandise only) | refunds are not stored (A3), so net sales equals gross sales minus discounts until refunds exist |
| **Refunds** | **Needs approval, data absent** | no definition and no records | requires the Commerce refund decision |
| **Revenue** (generic) | **Needs approval** | the dashboard's *collected revenue* is the only coded meaning. Decide whether revenue is recognized on order, on collection or on delivery, and whether shipping is revenue | AI tools must say "collected revenue" until decided |
| **Cost of goods sold** | **Needs approval, data absent** | requires cost per variant and a costing method (latest, weighted average, FIFO) | A4 |
| **Gross profit** | **Needs approval, data absent** | proposed: net sales minus COGS, shipping treatment decided separately | A4 |
| **Net profit** | **Needs approval, data absent** | would also need operating expenses, gateway fees, shipping cost, taxes; none stored | out of AI scope until the business defines and stores them |
| **Inventory on hand (as stored)** | Defined in code | `ProductVariant.stock`, the quantity the checkout will sell (`stock >= quantity`); it is already net of units committed to orders | `lib/admin/inventory.ts`, `lib/actions/order.actions.ts` |
| **Reserved inventory** | **Needs approval** | not modeled. Because units leave `stock` at order creation, a physical count would be `stock` plus units in orders not yet shipped. Proposed: reserved = sum of `OrderItem.quantity` for orders in `PENDING`, `CONFIRMED`, `PROCESSING` | decide when goods physically leave |
| **Incoming inventory** | **Needs approval, data absent** | no purchase or expected-delivery data | A7 |
| **Available inventory** | Defined in code | equals `stock` as stored (the sellable quantity). If "on hand" is redefined as physical, available = physical on hand minus reserved, which equals `stock` | keep one name per meaning |
| **Slow-moving product** | **Needs approval** | not defined. Proposed parameters: look-back window, units sold below a threshold, and a minimum time in stock; "time in stock" has no dedicated field and would be derived from `createdAt` and ledger `RESTOCK` rows | owner picks the numbers |

Cancellations: an order's `CANCELLED` status excludes it from gross order value (code), restores stock with a `RETURN`
ledger row (code), and cannot be done by the admin action while a payment is authorized, paid or partially refunded (code).

## 5. Summary

**Confirmed present:** catalog, variants and stock, a stock ledger with reasons, orders with immutable item snapshots, payments
and webhook events, coupons, an audit table, human support threads, notifications, Arabic/English, validated environment, owner-scoped query patterns.

**Confirmed absent:** product cost, suppliers and purchasing data, incoming stock, reservations as a concept, refund records,
structured product specifications, reviews, search aliases, store-policy content, AI conversations, usage tracking, permissions
beyond one role string, a shared rate-limit store, scheduling.

**Assumptions to verify before dependent phases:** ledger completeness for older orders (A5), history depth (A14), the
owner's reading of the Commerce phase numbers (`docs/roadmap.md` section 2).

**Recommendations:** extract dashboard queries into server-only metric services before AI-3; decide cost, supplier and refund
data ownership in Commerce Phase 6 or Phase 5 so AI-3 and AI-4 do not wait on a new data project; adopt the definitions above (or amend them) in one approval.

---

## Amendment 2026-12-15: AI-0 findings re-verified against the AI-1.1 code (history above preserved)

AI-2 was required to re-check AI-0's findings rather than assume them. Result:

| AI-0 finding | Re-verified 2026-12-15 |
|---|---|
| No verified shipping rule | **Confirmed present:** 7,500 piastres, free from 150,000, single STANDARD method (`lib/commerce/money.ts`). Used through the Commerce function, not restated. |
| COD and online payment | **Confirmed, with a nuance:** online payment exists only when `PAYMENT_PROVIDER=PAYMOB` (`isPaymobEnabled()`); the policy source takes that as an input rather than asserting it. |
| No verified customer-support hours | **Partly stale.** `lib/support.ts` defines `SUPPORT_AUTO_REPLY_HOURS` ("Monday to Friday, 9:00 AM-6:00 PM (EET)", bilingual), documented there as the canonical value for the UI and auto-replies, and the support page displays it. AI-0's search missed it because the dictionary string carries an `{hours}` placeholder. It is used verbatim by import. Whether it is an intended customer-facing commitment is owner decision AI2-D5. |
| No verified return/refund policy | Confirmed absent (AI2-D3). |
| No verified delivery time | Confirmed absent (AI2-D4). |
| No verified delivery coverage | Confirmed absent. Checkout only restricts the map pin to an Egypt bounding box, which is input validation and not a coverage statement (AI2-D4). |
| No structured product attributes | Confirmed: variants carry only name, size, color, SKU, price, compare-at price and stock (AI2-D2). |
| Catalog language | **New finding:** the seed catalog is English-only; there is no approved bilingual vocabulary, so Arabic queries cannot find English-named products (AI2-D1). |
| Order states | **Clarification:** `PAID` is a `PaymentStatus`; `OrderStatus` is PENDING, CONFIRMED, PROCESSING, SHIPPED, DELIVERED, CANCELLED. |
| No shipment tracking | Confirmed absent; `trackingAvailable` is always false. |
| Owner-scoped order read | Existing pages query `findFirst({ where: { id, userId } })` inline; AI-2 adds its own service with the same predicate, tested on PostgreSQL. |
| Price helper | `getEffectiveSortPrice` uses floating point; AI-2 uses the string-based `moneyToCents` instead. |
