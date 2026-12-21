/**
 * Maps a key press on a gallery thumbnail to the index that should become
 * selected (and focused), or `null` when the key is not a gallery key.
 * In RTL the horizontal arrows swap so "forward" follows the reading
 * direction. Navigation wraps at both ends.
 */
export function getGalleryTarget(key: string, current: number, total: number, rtl: boolean): number | null {
  if (total < 1) return null;
  const next = rtl ? "ArrowLeft" : "ArrowRight";
  const previous = rtl ? "ArrowRight" : "ArrowLeft";
  if (key === next) return (current + 1) % total;
  if (key === previous) return (current - 1 + total) % total;
  if (key === "Home") return 0;
  if (key === "End") return total - 1;
  return null;
}
