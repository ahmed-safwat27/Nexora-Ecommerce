/**
 * Deterministically derives a URL-safe slug from free text.
 *
 * Pure and predictable on purpose: Admin forms use this to suggest a slug
 * from the name field so staff rarely need to type one by hand, but it is
 * never authoritative — the server still validates and enforces slug
 * uniqueness at write time.
 */
export function slugify(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100);
}
