/**
 * Shared phone-number input normalization (Phase 4C).
 *
 * Customers on Arabic keyboards type Arabic-Indic (٠١٢٣٤٥٦٧٨٩) or Eastern
 * Arabic/Persian (۰۱۲۳۴۵۶۷۸۹) digits, and numbers pasted from chats or web pages
 * often carry invisible direction marks or non-breaking spaces. The validation
 * pattern only accepts ASCII, so those customers were rejected for a number
 * that is perfectly valid.
 *
 * This converts the REPRESENTATION only, before validation and persistence:
 *
 * - Arabic-Indic digits (U+0660-0669) and Eastern Arabic/Persian digits
 *   (U+06F0-06F9) become ASCII 0-9, one for one.
 * - Invisible bidi controls (LRM/RLM/ALM, embeddings, overrides, isolates) are
 *   removed. They carry no characters of the number.
 * - Non-breaking spaces (U+00A0, U+202F) become ordinary spaces.
 *
 * Deliberately NOT done (no aggressive rewriting): leading zeroes, a leading
 * "+", and the customer's own spaces, parentheses and hyphens are preserved
 * exactly; no country code is added, "00" is not turned into "+", nothing is
 * reformatted or re-grouped. Anything else (letters, other symbols) is left in
 * place so the validator can reject it. Server-side validation stays
 * authoritative: this only runs in front of it.
 */

export const PHONE_PATTERN = /^\+?[0-9 ()-]+$/;

const ARABIC_INDIC_ZERO = 0x0660;
const EASTERN_ARABIC_INDIC_ZERO = 0x06f0;

function isBidiControl(code: number): boolean {
  return (
    code === 0x061c || // ARABIC LETTER MARK
    code === 0x200e || // LEFT-TO-RIGHT MARK
    code === 0x200f || // RIGHT-TO-LEFT MARK
    (code >= 0x202a && code <= 0x202e) || // embeddings / overrides / pop
    (code >= 0x2066 && code <= 0x2069) // isolates
  );
}

export function normalizePhoneInput(input: string): string {
  let result = "";
  for (const character of input) {
    const code = character.codePointAt(0) ?? 0;
    if (code >= ARABIC_INDIC_ZERO && code <= ARABIC_INDIC_ZERO + 9) {
      result += String(code - ARABIC_INDIC_ZERO);
    } else if (code >= EASTERN_ARABIC_INDIC_ZERO && code <= EASTERN_ARABIC_INDIC_ZERO + 9) {
      result += String(code - EASTERN_ARABIC_INDIC_ZERO);
    } else if (isBidiControl(code)) {
      continue;
    } else if (code === 0x00a0 || code === 0x202f) {
      result += " ";
    } else {
      result += character;
    }
  }
  return result;
}
