import { DEFAULT_ALIAS_INDEX, type AliasIndex } from "./aliases";
import { compactCode, fuzzyMatches, normalizeText, STOPWORDS, tokenize, tokenVariants } from "./normalize";
import { isInStock, minPriceCents, type CatalogProduct } from "../catalog-types";

/**
 * Deterministic product ranking. No model, no randomness, no network, no I/O.
 *
 * Fields, in descending weight: SKU (exact/prefix of the whole code only) 12, name 10, brand 6, category 5, variant attributes
 * (variant name, size, color) 5, short description 2, description 1.
 * Match quality multipliers: exact 1.0, approved alias 0.9, prefix 0.7, fuzzy 0.4.
 *
 * Fuzzy matching is restricted: never on tokens containing digits, never under 4 characters, at most 1 edit up to 7 characters and
 * 2 beyond, short words must keep their first letter, and it applies to name/brand/category/variant fields only (never free text).
 *
 * A product is returned only if at least HALF of the significant (non-stopword) query tokens matched AND at least one match is in a
 * structured field (not only in free-text description). Results are ordered by a TIER first, so an exact match can never be outranked by a fuzzy one:
 *   tier 3: every significant token matched exactly (or via an approved alias, or an exact SKU)
 *   tier 2: every token matched, some only as a prefix
 *   tier 1: every token matched, some only fuzzily
 *   tier 0: only some of the tokens matched
 * then score, then availability, then lower price, then newer, then id: a total order, so identical input always gives identical output.
 */

export type MatchField = "sku" | "name" | "brand" | "category" | "variant" | "summary" | "description";
export type MatchQuality = "exact" | "alias" | "prefix" | "fuzzy";

const WEIGHT: Record<MatchField, number> = { sku: 12, name: 10, brand: 6, category: 5, variant: 5, summary: 2, description: 1 };
const MULTIPLIER: Record<MatchQuality, number> = { exact: 1, alias: 0.9, prefix: 0.7, fuzzy: 0.4 };
const FUZZY_FIELDS: ReadonlySet<MatchField> = new Set(["name", "brand", "category", "variant"]);
const STRUCTURED: ReadonlySet<MatchField> = new Set(["sku", "name", "brand", "category", "variant"]);
const DESCRIPTION_CHARS = 600;

export type SearchHit = Readonly<{
  product: CatalogProduct;
  tier: 0 | 1 | 2 | 3;
  score: number;
  matchedOn: readonly MatchField[];
  /** The weakest quality used among matched tokens. */
  quality: MatchQuality;
}>;

export type SearchOutcome = Readonly<{
  /** ranked: terms matched against the catalog. browse: no significant terms, so products are listed newest-first. */
  mode: "ranked" | "browse";
  significantTokens: readonly string[];
  hits: readonly SearchHit[];
}>;

type FieldIndex = Record<Exclude<MatchField, "sku">, Set<string>>;

function addTokens(target: Set<string>, text: string | null | undefined): void {
  if (!text) return;
  for (const token of tokenize(text)) for (const variant of tokenVariants(token)) target.add(variant);
}

function indexProduct(product: CatalogProduct): { fields: FieldIndex; skus: string[]; nameNormalized: string } {
  const fields: FieldIndex = { name: new Set(), brand: new Set(), category: new Set(), variant: new Set(), summary: new Set(), description: new Set() };
  addTokens(fields.name, product.name);
  addTokens(fields.brand, product.brand);
  addTokens(fields.category, product.categoryName);
  for (const v of product.variants) {
    addTokens(fields.variant, v.name);
    addTokens(fields.variant, v.size);
    addTokens(fields.variant, v.color);
  }
  addTokens(fields.summary, product.shortDescription);
  addTokens(fields.description, product.description.slice(0, DESCRIPTION_CHARS));
  return { fields, skus: product.variants.map((v) => compactCode(v.sku)), nameNormalized: normalizeText(product.name) };
}

type TokenMatch = { field: MatchField; quality: MatchQuality; score: number };

function matchToken(token: string, aliasTokens: readonly string[], fields: FieldIndex): TokenMatch | null {
  let best: TokenMatch | null = null;
  const consider = (field: MatchField, quality: MatchQuality) => {
    const score = WEIGHT[field] * MULTIPLIER[quality];
    if (!best || score > best.score) best = { field, quality, score };
  };
  const forms = tokenVariants(token);
  const hasDigit = /\p{N}/u.test(token);
  for (const field of Object.keys(fields) as Array<keyof FieldIndex>) {
    const set = fields[field];
    if (forms.some((f) => set.has(f))) consider(field, "exact");
    else if (aliasTokens.length > 0 && aliasTokens.every((a) => set.has(a))) consider(field, "alias");
    else {
      if (!hasDigit && token.length >= 3) {
        for (const candidate of set) if (candidate.startsWith(token) && candidate !== token) { consider(field, "prefix"); break; }
      }
      if (FUZZY_FIELDS.has(field) && !best) {
        for (const candidate of set) if (forms.some((f) => fuzzyMatches(f, candidate))) { consider(field, "fuzzy"); break; }
      }
    }
  }
  return best;
}

export function searchCatalog(corpus: readonly CatalogProduct[], query: string, options: { aliasIndex?: AliasIndex } = {}): SearchOutcome {
  const aliasIndex = options.aliasIndex ?? DEFAULT_ALIAS_INDEX;
  const tokens = tokenize(query);
  // A token is a stopword if it or its prefix-stripped form is one ("للاستخدام" = "ل" + "الاستخدام").
  const significant = tokens.filter((t) => !tokenVariants(t).some((v) => STOPWORDS.has(v)));
  const compactQuery = compactCode(query.slice(0, 120));
  const normalizedQuery = normalizeText(query.slice(0, 400));

  const order = (a: CatalogProduct, b: CatalogProduct): number => {
    const stock = Number(isInStock(b)) - Number(isInStock(a));
    if (stock !== 0) return stock;
    const price = minPriceCents(a) - minPriceCents(b);
    if (price !== 0) return price;
    const age = b.createdAt.getTime() - a.createdAt.getTime();
    if (age !== 0) return age;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  };

  const hits: SearchHit[] = [];
  // A query made only of numbers ("500", or "a5x" once split) cannot carry a text search: numbers qualify words, they are not words.
  const searchable = significant.some((t) => !/^\p{N}+$/u.test(t));
  for (const product of corpus) {
    const index = indexProduct(product);

    // Whole-query SKU match: the strongest signal there is. A code-like query (4+ characters containing a digit) that is only
    // the beginning of a SKU is a prefix match; plain words never prefix-match SKUs.
    if (compactQuery.length >= 4) {
      if (index.skus.includes(compactQuery)) { hits.push({ product, tier: 3, score: 1000, matchedOn: ["sku"], quality: "exact" }); continue; }
      if (/[0-9-]/.test(query) && index.skus.some((s) => s.startsWith(compactQuery))) {
        hits.push({ product, tier: 2, score: 100 + WEIGHT.sku * MULTIPLIER.prefix, matchedOn: ["sku"], quality: "prefix" });
        continue;
      }
    }
    if (!searchable) continue;

    let matched = 0;
    let total = 0;
    let structured = false;
    let weakest: MatchQuality = "exact";
    let usedAlias = false;
    const matchedOn = new Set<MatchField>();
    const rankQuality: Record<MatchQuality, number> = { exact: 3, alias: 3, prefix: 2, fuzzy: 1 };
    for (const token of significant) {
      const m = matchToken(token, aliasIndex.get(token) ?? [], index.fields);
      if (!m) continue;
      matched += 1;
      total += m.score;
      matchedOn.add(m.field);
      if (STRUCTURED.has(m.field)) structured = true;
      if (m.quality === "alias") usedAlias = true;
      if (rankQuality[m.quality] < rankQuality[weakest]) weakest = m.quality;
    }
    if (matched === 0 || matched * 2 < significant.length || !structured) continue;

    let score = total;
    if (index.nameNormalized === normalizedQuery) score += 40;
    else if (normalizedQuery.length >= 3 && index.nameNormalized.includes(normalizedQuery)) score += 20;
    const full = matched === significant.length;
    const tier: SearchHit["tier"] = !full ? 0 : weakest === "fuzzy" ? 1 : weakest === "prefix" ? 2 : 3;
    hits.push({ product, tier, score, matchedOn: [...matchedOn].sort(), quality: weakest === "exact" && usedAlias ? "alias" : weakest });
  }

  if (!searchable && hits.length === 0 && significant.length === 0) {
    // Nothing searchable at all ("I need a useful product"): browse newest-first, in-stock first.
    const browse = [...corpus].sort((a, b) => Number(isInStock(b)) - Number(isInStock(a)) || b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? -1 : 1));
    return { mode: "browse", significantTokens: [], hits: browse.map((product): SearchHit => ({ product, tier: 0, score: 0, matchedOn: [], quality: "exact" })) };
  }

  hits.sort((a, b) => b.tier - a.tier || b.score - a.score || order(a.product, b.product));
  return { mode: "ranked", significantTokens: significant, hits };
}
