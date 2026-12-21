import { normalizeText, tokenize, tokenVariants } from "./search/normalize";

/**
 * Server-side gate for disclosing a delivery address. The model chooses the tool argument `includeDeliveryAddress`, so a prompt
 * injection (in a product description, say) could try to set it. The tool therefore honors the flag only if THE CUSTOMER'S OWN
 * message for this turn asks about an address. Deliberately narrow: "where is my order" is NOT an address question.
 */
const ADDRESS_WORDS: ReadonlySet<string> = new Set(["address", "addresses", "عنوان", "عنواني", "عناوين", "عنوانى"].map((w) => normalizeText(w)));

export function userAsksForDeliveryAddress(message: string): boolean {
  for (const token of tokenize(message)) for (const variant of tokenVariants(token)) if (ADDRESS_WORDS.has(variant)) return true;
  return false;
}
