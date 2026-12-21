import type { InventoryReason, Prisma } from "@/lib/generated/prisma/client";

export function calculateAdjustedStock(currentStock: number, adjustment: number): number {
  if (!Number.isInteger(currentStock) || currentStock < 0) throw new Error("Current stock is invalid");
  if (!Number.isInteger(adjustment) || adjustment === 0) throw new Error("Adjustment must be a non-zero integer");
  const next = currentStock + adjustment;
  if (next < 0) throw new Error("Stock cannot become negative");
  return next;
}

// ---------------------------------------------------------------------------
// Ledgered stock mutations for order-driven flows.
//
// Invariant: every real ProductVariant.stock change is paired with exactly one
// InventoryTransaction row. These helpers do both writes on the SAME Prisma
// transaction client, so they must only be called from inside
// `prisma.$transaction(async (tx) => ...)`. If the ledger insert throws, the
// caller's transaction rolls back the stock change too; if the guarded stock
// update matches nothing, no ledger row is written and `null` is returned.
//
// The stock update is a single `UPDATE ... WHERE <guard> RETURNING stock`
// statement, so the ledger's stockBefore/stockAfter come from the row that was
// actually updated (never from a separate, possibly stale read) and satisfy the
// DB check `stockAfter = stockBefore + adjustment`.
//
// Type-level guard: Prisma's `TransactionClient` omits `$connect`, `$disconnect`,
// `$on`, `$use` and `$extends`, which the root client has. Requiring
// `$connect?: never` therefore makes the compiler reject the root client (and
// the `prisma` singleton) while still accepting the `tx` of an interactive
// transaction. This is compile-time only; it cannot stop untyped JS callers.
// ---------------------------------------------------------------------------

type StockLedgerInput = {
  variantId: string;
  productId: string;
  quantity: number;
  actorId: string;
  reason: InventoryReason;
  note?: string;
};
/** `ledgerId` is the InventoryTransaction written for this change: the stable identity of the stock event (Phase 7 stock alerts). */
export type StockMutationResult = { stockBefore: number; stockAfter: number; ledgerId: string };
type LedgerTransactionClient = Prisma.TransactionClient & { $connect?: never };

function assertPositiveQuantity(quantity: number) {
  if (!Number.isInteger(quantity) || quantity <= 0) throw new RangeError("Stock quantity must be a positive integer");
}

/**
 * Atomically deducts stock if the variant is ACTIVE and has at least `quantity`
 * units, then records a negative ledger entry. Returns `null` (and writes
 * nothing) when the variant is missing, inactive, or has insufficient stock.
 */
export async function deductVariantStock(tx: LedgerTransactionClient, input: StockLedgerInput): Promise<StockMutationResult | null> {
  assertPositiveQuantity(input.quantity);
  const [updated] = await tx.productVariant.updateManyAndReturn({
    where: { id: input.variantId, productId: input.productId, status: "ACTIVE", stock: { gte: input.quantity } },
    data: { stock: { decrement: input.quantity } },
    select: { stock: true },
  });
  if (!updated) return null;
  const result = { stockBefore: updated.stock + input.quantity, stockAfter: updated.stock };
  const entry = await tx.inventoryTransaction.create({ data: { variantId: input.variantId, actorId: input.actorId, adjustment: -input.quantity, ...result, reason: input.reason, note: input.note }, select: { id: true } });
  return { ...result, ledgerId: entry.id };
}

/**
 * Atomically adds stock back to an existing variant (any status, matching the
 * previous cancellation behaviour), then records a positive ledger entry.
 * Returns `null` (and writes nothing) when the variant no longer exists.
 */
export async function restoreVariantStock(tx: LedgerTransactionClient, input: StockLedgerInput): Promise<StockMutationResult | null> {
  assertPositiveQuantity(input.quantity);
  const [updated] = await tx.productVariant.updateManyAndReturn({
    where: { id: input.variantId, productId: input.productId },
    data: { stock: { increment: input.quantity } },
    select: { stock: true },
  });
  if (!updated) return null;
  const result = { stockBefore: updated.stock - input.quantity, stockAfter: updated.stock };
  const entry = await tx.inventoryTransaction.create({ data: { variantId: input.variantId, actorId: input.actorId, adjustment: input.quantity, ...result, reason: input.reason, note: input.note }, select: { id: true } });
  return { ...result, ledgerId: entry.id };
}
