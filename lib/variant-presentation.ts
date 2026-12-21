type VariantLike = { name: string; size?: string | null; color?: string | null };

/**
 * Secondary line for a variant tile built only from stored `size`/`color`
 * values, skipping any value the variant name already spells out
 * ("Black / M" + size "M" + color "Black" adds nothing).
 */
export function getVariantDetailLine(variant: VariantLike): string | null {
  const name = variant.name.toLowerCase();
  const parts = [variant.size, variant.color]
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value) && !name.includes(value!.toLowerCase()));
  return parts.length ? parts.join(" · ") : null;
}

/** Clamps a requested quantity to `[1, stock]` (and to 1 when nothing is in stock). */
export function clampQuantity(requested: number, stock: number): number {
  const max = Math.max(1, Math.floor(stock));
  if (!Number.isFinite(requested)) return 1;
  return Math.min(Math.max(1, Math.floor(requested)), max);
}
