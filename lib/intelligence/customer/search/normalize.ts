/**
 * Deterministic text normalization for Customer AI search (no dependencies, no model, no network).
 *
 * Arabic ("safe" normalization = only mappings that merge spellings people really mix up when typing; applied identically to the
 * query and to catalog text, so they can only merge equivalence classes, never invent a match between unrelated words):
 *   - strip tashkeel (diacritics) and tatweel
 *   - alef variants (أ إ آ ٱ) -> ا ; alef maqsura ى -> ي ; hamza-on-carrier ؤ -> و, ئ -> ي ; ta marbuta ة -> ه
 *   - Arabic-Indic and Persian digits -> ASCII digits
 * Latin: NFKC, lowercase, strip accents. Everything that is not a letter or digit becomes a space; letter/digit boundaries are
 * split ("500egp" -> "500 egp"). It does NOT transliterate between scripts and does NOT translate: bridging Arabic and English
 * vocabulary requires an owner-approved alias source (see aliases.ts), which does not exist yet.
 */

const TASHKEEL = /[\u064B-\u065F\u0670\u06D6-\u06ED]/g;

export function normalizeText(input: string): string {
  let s = input.normalize("NFKC").toLowerCase();
  s = s.replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660));
  s = s.replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0));
  s = s.replace(TASHKEEL, "").replace(/\u0640/g, "");
  s = s.replace(/[أإآٱ]/g, "ا").replace(/ى/g, "ي").replace(/ؤ/g, "و").replace(/ئ/g, "ي").replace(/ة/g, "ه");
  s = s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  s = s.replace(/[^\p{L}\p{N}]+/gu, " ");
  s = s.replace(/(\p{L})(\p{N})/gu, "$1 $2").replace(/(\p{N})(\p{L})/gu, "$1 $2");
  return s.trim().replace(/\s+/g, " ");
}

/** Lowercase letters and digits only: the comparison form for SKUs ("HD-BLK-M" == "hd blk m" == "hdblkm"). */
export function compactCode(input: string): string {
  return normalizeText(input).replace(/\s+/g, "");
}

export const MAX_QUERY_TOKENS = 12;
export const MAX_TOKEN_CHARS = 40;

/** Normalized tokens, bounded. Single non-digit characters are dropped (noise); digits are kept ("3", "500"). */
export function tokenize(input: string): string[] {
  const out: string[] = [];
  for (const raw of normalizeText(input.slice(0, 400)).split(" ")) {
    if (!raw) continue;
    if (raw.length === 1 && !/\p{N}/u.test(raw)) continue;
    out.push(raw.slice(0, MAX_TOKEN_CHARS));
    if (out.length >= MAX_QUERY_TOKENS) break;
  }
  return out;
}

const RAW_STOPWORDS_EN = [
  "a", "an", "the", "i", "me", "my", "we", "you", "your", "for", "of", "in", "on", "at", "to", "is", "are", "do", "does", "have", "has", "any", "some", "what",
  "which", "show", "find", "need", "want", "looking", "look", "search", "please", "can", "could", "would", "like", "with", "about", "from", "this", "that", "it",
  "its", "and", "or", "under", "below", "than", "less", "over", "up", "get", "give", "tell", "there", "here", "how", "much", "many", "most", "more", "best",
  "good", "great", "nice", "useful", "everyday", "daily", "use", "used", "using", "product", "products", "item", "items", "thing", "things", "something",
  "anything", "similar", "suitable", "available", "stock", "other", "another", "cheap", "cheaper", "affordable", "budget", "egp", "pound", "pounds", "one", "ones",
  "be", "im", "ive", "am", "so", "also", "too", "not", "no", "yes", "if", "then", "when", "where", "who", "whom", "us", "our", "store", "shop", "sell", "sells",
  "buy", "purchase", "compare", "comparison", "versus", "vs", "between", "than", "different", "difference", "option", "options", "category", "categories",
];
const RAW_STOPWORDS_AR = [
  "في", "من", "الى", "إلى", "على", "عن", "مع", "هل", "ما", "ماذا", "عايز", "عاوز", "عايزه", "عاوزه", "اريد", "أريد", "ابحث", "ادور", "دور", "عندكم", "عندك", "لو",
  "سمحت", "ممكن", "انا", "أنا", "لي", "لدي", "فيه", "فى", "ده", "دي", "دا", "هذا", "هذه", "هذي", "منتج", "منتجات", "حاجه", "حاجة", "اي", "أي", "ايه", "إيه", "كل",
  "او", "أو", "مناسب", "مناسبه", "متاح", "متاحه", "متوفر", "متوفره", "شبيه", "مشابه", "مشابهه", "رخيص", "ارخص", "أرخص", "افضل", "أفضل", "استخدام", "يومي", "يوميا",
  "مفيد", "مفيده", "جنيه", "جنية", "ميزانيه", "ميزانية", "قارن", "مقارنه", "مقارنة", "بين", "غير", "تاني", "تانى", "اخر", "آخر", "كده", "كدا", "بتاع", "بتاعت",
  "عندي", "معايا", "حوالي", "تقريبا", "اقل", "أقل", "اكتر", "أكثر", "اكثر", "الاحسن", "الأفضل", "محتاج", "محتاجه", "نفس", "زي", "زى", "مثل", "فين", "ازاي", "كام",
];

/** Stopwords are applied to the normalized form of each word, so spelling variants of a stopword are also stopwords. */
export const STOPWORDS: ReadonlySet<string> = new Set([...RAW_STOPWORDS_EN, ...RAW_STOPWORDS_AR].map((w) => normalizeText(w)).filter(Boolean));

/** Light variants of a token for matching: with the Arabic definite article removed, and with an English plural removed. */
const ARABIC_WORD = /^[\u0600-\u06FF]+$/;
/** Common attached prefixes, longest first: conjunction/preposition + article, then the article, then a single-letter clitic. */
const AR_PREFIXES = ["وبال", "ولل", "وال", "بال", "كال", "فال", "لل", "ال"] as const;
const AR_CLITICS = ["و", "ف", "ب", "ل", "ك"] as const;

export function tokenVariants(token: string): string[] {
  const variants = new Set<string>([token]);
  if (ARABIC_WORD.test(token)) {
    // Bounded stripping: the remainder must stay a plausible word (>= 3 letters; >= 4 for a single-letter clitic on a >= 5 letter token),
    // so short words are never cut down into something unrelated. The stripped form is only an ADDITIONAL form to match, never a replacement.
    const prefix = AR_PREFIXES.find((p) => token.startsWith(p) && token.length - p.length >= 3);
    if (prefix) variants.add(token.slice(prefix.length));
    else {
      const clitic = AR_CLITICS.find((p) => token.startsWith(p));
      if (clitic && token.length >= 5 && token.length - 1 >= 4) variants.add(token.slice(1));
    }
  }
  if (/^[a-z]+$/.test(token) && token.length > 3) {
    if (token.endsWith("ies")) variants.add(`${token.slice(0, -3)}y`);
    else if (token.endsWith("es")) variants.add(token.slice(0, -2));
    if (token.endsWith("s")) variants.add(token.slice(0, -1));
  }
  return [...variants];
}

/** Maximum edit distance allowed for a token, or 0 when fuzzy matching is not permitted for it. */
export function allowedEditDistance(token: string): number {
  if (/\p{N}/u.test(token)) return 0; // numbers and SKU-like tokens must match exactly
  const length = [...token].length;
  if (length < 4) return 0;
  return length <= 7 ? 1 : 2;
}

/** Optimal-string-alignment distance (insert, delete, substitute, adjacent transposition), early-exit above `max`. */
export function boundedEditDistance(a: string, b: string, max: number): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const x = [...a];
  const y = [...b];
  let prev2: number[] = [];
  let prev: number[] = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i += 1) {
    const cur: number[] = [i];
    let rowMin = i;
    for (let j = 1; j <= y.length; j += 1) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && x[i - 1] === y[j - 2] && x[i - 2] === y[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[y.length];
}

/**
 * Whether `query` may fuzzy-match `field`. Beyond the distance bound: short words (<= 5 letters) must share their first letter,
 * which blocks the classic false positives (bags/tags, tote/note, mug/rug) while still catching typos inside the word.
 */
export function fuzzyMatches(query: string, field: string): boolean {
  const max = allowedEditDistance(query);
  if (max === 0 || query === field) return false;
  const length = [...query].length;
  if (length <= 5 && [...query][0] !== [...field][0]) return false;
  return boundedEditDistance(query, field, max) <= max;
}
