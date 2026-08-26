export function calculateAdjustedStock(currentStock: number, adjustment: number): number {
  if (!Number.isInteger(currentStock) || currentStock < 0) throw new Error("Current stock is invalid");
  if (!Number.isInteger(adjustment) || adjustment === 0) throw new Error("Adjustment must be a non-zero integer");
  const next = currentStock + adjustment;
  if (next < 0) throw new Error("Stock cannot become negative");
  return next;
}
