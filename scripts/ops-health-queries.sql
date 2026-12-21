-- Nexora operational health queries (Phase 9). READ-ONLY: every statement is a SELECT. Safe to run against production with a
-- read-only role, e.g.:  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -X -f scripts/ops-health-queries.sql
-- Output contains counts, ages and enum values only: no customer names, emails, message text or payment payloads.
-- See docs/phase9-operational-readiness.md for the response to each signal and the suggested thresholds.
\pset format aligned
\echo '== 1. Support queue: conversations awaiting support (status OPEN, the app''s "awaiting support" view) and how long they have waited'
SELECT count(*) AS awaiting_support,
       count(*) FILTER (WHERE "lastCustomerSeq" > "adminReadSeq") AS not_yet_opened_by_an_admin,
       coalesce(round(extract(epoch FROM (now() - min("lastMessageAt"))) / 3600.0, 1), 0) AS oldest_waiting_hours,
       count(*) FILTER (WHERE "lastMessageAt" < now() - interval '24 hours') AS waiting_over_24h,
       count(*) FILTER (WHERE "lastMessageAt" < now() - interval '72 hours') AS waiting_over_72h
FROM "SupportConversation"
WHERE status = 'OPEN';

\echo '== 2. Support: conversations by status'
SELECT status, count(*) AS conversations FROM "SupportConversation" GROUP BY status ORDER BY status;

\echo '== 3. Payment reconciliation cases needing a human (OPEN / UNDER_REVIEW)'
SELECT status, reason, count(*) AS cases,
       round(extract(epoch FROM (now() - min("createdAt"))) / 3600.0, 1) AS oldest_hours
FROM "PaymentReconciliationCase" WHERE status IN ('OPEN', 'UNDER_REVIEW') GROUP BY status, reason ORDER BY oldest_hours DESC NULLS LAST;

\echo '== 4. Payments stuck in PENDING for more than 2 hours (abandoned hosted checkout or lost callback)'
SELECT provider, count(*) AS stuck_pending,
       round(extract(epoch FROM (now() - min("createdAt"))) / 3600.0, 1) AS oldest_hours
FROM "Payment" WHERE status = 'PENDING' AND "createdAt" < now() - interval '2 hours' GROUP BY provider;

\echo '== 5. Notifications written in the last 24 hours, by type (a sudden zero for a busy store means writes are failing)'
SELECT type, audience, count(*) AS rows_24h FROM "Notification" WHERE "createdAt" > now() - interval '24 hours' GROUP BY type, audience ORDER BY rows_24h DESC;

\echo '== 6. Notification table size and oldest row (retention is operator-run, see docs/notifications.md)'
SELECT count(*) AS total_rows, min("createdAt") AS oldest FROM "Notification";

\echo '== 7. Orders created in the last 24 hours by status (checkout health)'
SELECT status, count(*) AS orders_24h FROM "Order" WHERE "createdAt" > now() - interval '24 hours' GROUP BY status ORDER BY status;

\echo '== 8. Low/out-of-stock active variants (inventory health)'
SELECT count(*) FILTER (WHERE stock = 0) AS out_of_stock, count(*) FILTER (WHERE stock > 0 AND stock <= 5) AS low_stock
FROM "ProductVariant" WHERE status = 'ACTIVE';

\echo '== 9. Database connections by state (pool exhaustion shows as many idle-in-transaction or a count near max_connections)'
SELECT state, count(*) AS connections FROM pg_stat_activity WHERE datname = current_database() GROUP BY state ORDER BY connections DESC;

\echo '== 10. Applied migrations (must match the repository; a failed one has finished_at NULL)'
SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS has_migrations_table \gset
\if :has_migrations_table
SELECT count(*) AS applied, count(*) FILTER (WHERE finished_at IS NULL) AS unfinished, max(migration_name) AS latest FROM _prisma_migrations;
\else
\echo '(skipped: this database has no _prisma_migrations table; it was not created by prisma migrate deploy)'
\endif
