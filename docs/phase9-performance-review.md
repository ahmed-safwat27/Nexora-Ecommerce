# Phase 9 performance review

All numbers are from a **single shared sandbox** (application, Chromium/curl and PostgreSQL competing for the same CPU), synthetic data,
no network latency. They are good for **relative** comparisons and for finding algorithmic problems. They are **not** production capacity
figures, and a local load test is not a production load test.

## 1. Support queries at 100,000 conversations (Phase 8 reproduction)
Dataset: 100,000 conversations, 130,000 messages, 20,001 users, 3,182 admin-unread (Phase 8's run had ~230,000 messages; message count does not
affect these queries). Real query functions from `lib/support/queries.ts` through Prisma + `@prisma/adapter-pg`, 30 runs, `auto_explain` plans captured.

| Operation | Median (p95) | Plan |
|---|---|---|
| Admin inbox, default / awaiting-support / unread filters | 1.6-2.2 ms (4-6 ms) | `Limit → Index Scan SupportConversation_lastMessageAt_id_idx`, 21 rows, **35 buffer hits** |
| Admin queue summary | 14.7 ms (15.3) | plan not captured |
| Admin unread badge count | 0.4 ms | plan not captured |
| Customer list (one customer) / customer badge | 1.1 ms / 0.4 ms | plan not captured |
| Admin search by **subject** | 143.7 ms (146.8) | `Seq Scan` of 100,000 conversations (ILIKE `%…%`) |
| Admin search by customer **name** substring | 130.1 ms (160.1) | Hash Left Join; `Seq Scan` of conversations and 20,001 users; **99,989 rows removed by filter**, ~2,400 buffers |
| Admin search by customer **e-mail** substring | 127.5 ms (131.5) | same |

(A first run with `auto_explain` logging every statement showed ≈5 ms for the inbox; the table above is a second run on the same data, medians of 30 (15 for the two
customer searches). Expect ±2x run-to-run variation on this shared sandbox.)

Phase 8 recorded ~1.5 ms inbox and ~92.8 ms substring search on different hardware: same orders of magnitude, same shapes.
**No index was added.** `ILIKE '%x%'` cannot use a btree; a trigram index needs `pg_trgm` (an extension/privilege dependency on managed databases) and
**four** GIN indexes to cover subject, name, e-mail and order number, with write amplification. The search is admin-only, rate-limited (120 reads/min)
and linear. **Revisit** if the admin search median exceeds ~300 ms on real hardware (roughly beyond 250-500k conversations).

## 2. Public catalog at 20,000 products / 40,000 variants (new)
Production build, `curl` x5 per URL, warm (first request cold):

| URL | Warm time |
|---|---|
| `/` | 35-56 ms (first request 0.9 s: cold) |
| `/categories/cat-1` | 54-100 ms (12 cards) |
| `/search?q=product` (newest first, 20,000 matches) | 106-156 ms |
| `/product/product-777` | 25-70 ms |
| `/search?q=product&sort=price-low` | **440-650 ms** (≈ 4x newest-first) |

Visibility rule confirmed on the way: products are public only if `ACTIVE`, in an `ACTIVE` category, with an `ACTIVE` variant **and at least one image**;
20,000 `DRAFT` products and 20,000 image-less products were correctly hidden.

### Finding P1 (EXISTING_LIMITATION; severity grows with catalog size)
`rankProductIdsByPrice` (`lib/catalog-query.ts`) loads **every matching product with all its active variants into Node memory**, sorts in JavaScript, then paginates. It is
reachable by anonymous visitors on `/categories/*` and `/search` with `sort=price-low|price-high`, and those pages are not rate-limited (only `/api/search` is).
Under 20 concurrent clients on one instance (80 requests each):

| Scenario | p50 | throughput | note |
|---|---|---|---|
| search, newest first | 2.5 s | 8.1 req/s | |
| search, price sort (all 20,000) | **8.7 s** | **2.3 req/s** | server RSS rose from ~335 MB to **745 MB** |
| category page | 0.94 s | 21 req/s | |
| product page | 0.49 s | 39 req/s | |

Cost is linear in matching products: negligible for a few thousand products, a self-inflicted denial-of-service amplifier at tens of thousands.
**Not fixed in Phase 9:** correct fixes change a core catalog query (push "cheapest purchasable variant" ordering into SQL, or maintain a denormalised
`minPrice` column transactionally) and need an additive migration plus tests; that is not justified without the **expected catalog size (OWNER_INPUT_REQUIRED)**.
Cheap interim controls if exposure matters: rate-limit these two sort values per IP, or cap the ranked set. Threshold to act: more than ~5,000 active products.

## 3. Other areas
| Area | Result |
|---|---|
| N+1 / repeated queries | Not found in the Support and catalog paths measured; **not audited** for cart, checkout, orders, dashboards beyond the existing integration tests. NOT_TESTED. |
| Polling | Badges poll once a minute only while the tab is visible (existing design, verified in source). |
| RSC payload size | ~50-60 KB base shell per page (nonce'd framework scripts), ~12 KB/product card. No optimisation attempted. |
| Memory growth over time | Only the load run above (745 MB RSS); no soak test. NOT_TESTED. |
| Slow external APIs (Cloudinary, Google, Paymob) | NOT_TESTED (no credentials); timeouts of provider calls not audited in this phase. |
| `EXPLAIN` of cart/checkout/orders/notifications/reconciliation at scale | NOT_TESTED; covered functionally by integration tests on small data. |
