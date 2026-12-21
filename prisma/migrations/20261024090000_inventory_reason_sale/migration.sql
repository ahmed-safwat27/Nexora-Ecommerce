-- AlterEnum
-- Order checkout deducts stock and must record that movement in the
-- InventoryTransaction ledger. None of the existing reasons describe a sale,
-- so one additive value is introduced. Cancellation restocks reuse RETURN.
ALTER TYPE "InventoryReason" ADD VALUE 'SALE';
