-- Phase 3: close a double-collection race.
--
-- lib/payments/events.ts guards against a second successful collection on
-- the same order with an application-level check ("does another Payment row
-- for this order already have status = 'PAID'?") inside a transaction. At
-- the database's default Read Committed isolation, two webhook deliveries
-- for two *different* Payment rows on the same order (e.g. a customer who
-- retried a Paymob attempt and ended up with two PENDING payments, then
-- completed both) can each pass that check concurrently before either
-- commits, since neither transaction can see the other's uncommitted write.
-- The result would be two Payment rows marked PAID for one Order.
--
-- A partial unique index closes this at the database level regardless of
-- isolation level or application logic: Postgres enforces uniqueness across
-- concurrent, in-flight transactions for any index, unlike a plain SELECT
-- check. The second concurrent UPDATE that would create a second PAID row
-- for the same order now fails with a unique-violation instead of silently
-- succeeding; lib/payments/events.ts catches that violation and treats the
-- event as ignored (see processVerifiedPaymentEvent).
CREATE UNIQUE INDEX "Payment_order_single_paid_collection"
  ON "Payment" ("orderId")
  WHERE "status" = 'PAID';
