import { normalizeText } from "./normalize";

/**
 * APPROVED ALIAS SOURCE (owner decision AI2-D1: NOT YET MADE).
 *
 * The catalog in this repository is English-only and no bilingual vocabulary has been approved by the owner. AI-0 left the alias
 * source as an owner decision, and inventing synonyms or Arabic equivalents would put unreviewed statements into customers'
 * search results. This list is therefore EMPTY by design. Search still works with exact, prefix and bounded-typo matching on the
 * catalog's own text; what it cannot do is bridge languages ("هودي" -> "hoodie") until the owner approves entries.
 *
 * To add vocabulary, append entries with full provenance. `buildAliasIndex` rejects any entry without it. Do not add entries
 * without the owner's written approval.
 */
export type ApprovedAlias = Readonly<{
  /** What a customer may type (any script). */
  alias: string;
  /** The catalog term it stands for (as it appears in catalog text). */
  canonical: string;
  /** Where the pairing comes from (a document, a catalog export, a person). */
  source: string;
  approvedBy: string;
  /** ISO date (YYYY-MM-DD). */
  approvedOn: string;
}>;

export const APPROVED_ALIASES: readonly ApprovedAlias[] = [];

export type AliasIndex = ReadonlyMap<string, readonly string[]>;

const MAX_ALIASES = 500;

/** Validate entries and index normalized alias -> normalized canonical tokens. Throws on any entry without full provenance. */
export function buildAliasIndex(entries: readonly ApprovedAlias[]): AliasIndex {
  if (entries.length > MAX_ALIASES) throw new Error(`Alias list exceeds ${MAX_ALIASES} entries`);
  const index = new Map<string, string[]>();
  for (const entry of entries) {
    const alias = normalizeText(entry.alias);
    const canonical = normalizeText(entry.canonical);
    if (!alias || !canonical || alias === canonical) throw new Error(`Invalid alias entry: ${JSON.stringify(entry.alias)}`);
    if (alias.split(" ").length > 1) throw new Error(`Alias must be a single word: ${JSON.stringify(entry.alias)}`);
    if (!entry.source?.trim() || !entry.approvedBy?.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(entry.approvedOn)) {
      throw new Error(`Alias entry ${JSON.stringify(entry.alias)} lacks source/approvedBy/approvedOn provenance`);
    }
    const existing = index.get(alias) ?? [];
    for (const token of canonical.split(" ")) if (!existing.includes(token)) existing.push(token);
    index.set(alias, existing);
  }
  return index;
}

export const DEFAULT_ALIAS_INDEX: AliasIndex = buildAliasIndex(APPROVED_ALIASES);
