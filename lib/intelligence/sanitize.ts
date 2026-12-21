import { AI_LIMITS } from "./types";

/**
 * Track B / AI-1: output and input sanitization.
 *
 * Model output is rendered as TEXT by the UI (React escapes it; nothing here is ever passed to
 * `dangerouslySetInnerHTML`). The sanitizer is defense in depth for the stored value and for any future consumer:
 * it removes control and bidirectional-override characters, strips HTML tags and comment blocks, reduces Markdown
 * links and images to their visible text (no link or image allow-list exists yet; AI-2 adds one together with its
 * product links), and bounds the length. It is a pure function and idempotent.
 */

// C0/C1 controls except tab and newline.
const CONTROL_CHARS = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g;
// Bidirectional embedding/override/isolate characters (U+202A-202E, U+2066-2069) can visually reorder text.
// U+200E/U+200F (LRM/RLM) are legitimate in Arabic text and are kept.
const BIDI_OVERRIDES = /[\u202A-\u202E\u2066-\u2069]/g;
const HTML_BLOCKS = /<\s*(script|style|iframe|object|embed)\b[\s\S]*?<\s*\/\s*\1\s*>/gi;
const HTML_COMMENTS = /<!--[\s\S]*?-->/g;
const HTML_TAGS = /<\/?[a-zA-Z!?][^>]*>/g;
const MD_IMAGE = /!\[([^\]\n]*)\]\([^)\n]*\)/g;
const MD_LINK = /\[([^\]\n]+)\]\([^)\n]*\)/g;

export type SanitizedText = Readonly<{ text: string; changed: boolean }>;

export function sanitizeAssistantText(raw: string, maxChars: number = AI_LIMITS.maxAssistantMessageChars): SanitizedText {
  let text = String(raw).normalize("NFC");
  text = text.replace(CONTROL_CHARS, "").replace(BIDI_OVERRIDES, "");
  // Remove opening of unterminated blocks too (a truncated `<script>` must not survive).
  text = text.replace(HTML_BLOCKS, "").replace(/<\s*(script|style|iframe|object|embed)\b[\s\S]*$/gi, "");
  text = text.replace(HTML_COMMENTS, "").replace(HTML_TAGS, "");
  text = text.replace(MD_IMAGE, "$1").replace(MD_LINK, "$1");
  text = text.replace(/\n{3,}/g, "\n\n").trim();
  if (text.length > maxChars) text = `${text.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
  return { text, changed: text !== raw };
}

/** Normalizes a user message: strips control and bidi-override characters, trims. Does not alter normal text. */
export function sanitizeUserText(raw: string): string {
  return String(raw).normalize("NFC").replace(CONTROL_CHARS, "").replace(BIDI_OVERRIDES, "").trim();
}

/** Single-line conversation title derived from the user's first message. */
export function deriveTitle(userText: string): string {
  const collapsed = userText.replace(/\s+/g, " ").trim();
  if (collapsed.length <= AI_LIMITS.titleChars) return collapsed;
  return `${collapsed.slice(0, AI_LIMITS.titleChars - 1).trimEnd()}…`;
}
