import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import { enumLabel } from "../lib/enum-labels";
import { getTranslations } from "../lib/i18n";
import { NOTIFICATION_AUDIENCE_OF, buildNotificationDraft } from "../lib/notifications/definitions";
import { notificationHref } from "../lib/notifications/render";
import { SUPPORT_AUTO_REPLY_HOURS } from "../lib/support";
import { clearDraft, newIdempotencyKey, readDraft, supportErrorText, supportFieldText, writeDraft } from "../lib/support/client";
import { decodeConversationCursor, encodeConversationCursor } from "../lib/support/cursor";
import { parseMessageWindow } from "../lib/support/http";
import {
  SUPPORT_CATEGORIES, SUPPORT_STATUSES, SUPPORT_THREAD_POLL_INTERVAL_MS, SUPPORT_BADGE_POLL_INTERVAL_MS, supportFail, supportOk,
  type SupportErrorCode, type SupportFieldError, type SupportStatus,
} from "../lib/support/model";
import { payloadHash } from "../lib/support/payload";
import { ADMIN_STATUS_TRANSITIONS, awaiting, canAdminChangeStatus, customerCanReply, adminCanReply, isNotifiedStatusTarget, nextStatusOnMessage } from "../lib/support/state-machine";
import {
  adminInboxQuerySchema, escapeLike, normalizeMessageText, normalizeSubject, parseConversationId, parseCreateConversationInput, parseReplyInput, parseStatusInput,
} from "../lib/support/validation";

const root = path.resolve(__dirname, "..");
const read = (relative: string) => readFileSync(path.join(root, relative), "utf8");
const walk = (dir: string): string[] => readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
  const relative = path.join(dir, entry.name);
  return entry.isDirectory() ? walk(relative) : [relative];
});
const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-8222-222222222222";

describe("Phase 8 state machine", () => {
  it("maps every (sender, status) pair exactly as documented", () => {
    const expected: Record<"CUSTOMER" | "ADMIN", Record<SupportStatus, SupportStatus | null>> = {
      CUSTOMER: { OPEN: "OPEN", WAITING_FOR_CUSTOMER: "OPEN", RESOLVED: "OPEN", CLOSED: null },
      ADMIN: { OPEN: "WAITING_FOR_CUSTOMER", WAITING_FOR_CUSTOMER: "WAITING_FOR_CUSTOMER", RESOLVED: null, CLOSED: null },
    };
    for (const role of ["CUSTOMER", "ADMIN"] as const) for (const status of SUPPORT_STATUSES) assert.equal(nextStatusOnMessage(role, status), expected[role][status], `${role} on ${status}`);
  });

  it("never lets a customer reopen a closed conversation and never lets an administrator reply into a finished one", () => {
    assert.equal(customerCanReply("CLOSED"), false);
    assert.equal(adminCanReply("CLOSED"), false);
    assert.equal(adminCanReply("RESOLVED"), false);
    assert.equal(customerCanReply("RESOLVED"), true, "the documented reopen rule");
    for (const from of SUPPORT_STATUSES) assert.equal(ADMIN_STATUS_TRANSITIONS[from].includes("WAITING_FOR_CUSTOMER"), false, "waiting is only ever reached by replying");
  });

  it("defines the explicit administrator transitions and treats the current status as a non-transition", () => {
    assert.deepEqual(ADMIN_STATUS_TRANSITIONS.OPEN, ["RESOLVED", "CLOSED"]);
    assert.deepEqual(ADMIN_STATUS_TRANSITIONS.WAITING_FOR_CUSTOMER, ["RESOLVED", "CLOSED"]);
    assert.deepEqual(ADMIN_STATUS_TRANSITIONS.RESOLVED, ["OPEN", "CLOSED"]);
    assert.deepEqual(ADMIN_STATUS_TRANSITIONS.CLOSED, ["OPEN"]);
    for (const status of SUPPORT_STATUSES) assert.equal(canAdminChangeStatus(status, status), false);
    assert.equal(canAdminChangeStatus("CLOSED", "RESOLVED"), false);
  });

  it("says who must act next, and which status changes notify the customer", () => {
    assert.deepEqual(SUPPORT_STATUSES.map(awaiting), ["SUPPORT", "CUSTOMER", "NONE", "NONE"]);
    assert.deepEqual(SUPPORT_STATUSES.filter(isNotifiedStatusTarget), ["OPEN", "RESOLVED", "CLOSED"]);
  });
});

describe("Phase 8 validation", () => {
  it("normalizes message text: NFC, LF line breaks, trimmed, bidi overrides removed, ordinary direction marks kept", () => {
    const check = (raw: unknown) => normalizeMessageText(raw);
    assert.deepEqual(check("  e\u0301cole  "), { ok: true, value: "\u00e9cole" });
    assert.deepEqual(check("a\r\nb\rc"), { ok: true, value: "a\nb\nc" });
    assert.deepEqual(check("ab\u202Ecd\u202A\u2066ef\u2069"), { ok: true, value: "abcdef" });
    assert.deepEqual(check("مرحبا\u200F بالعالم\u061C"), { ok: true, value: "مرحبا\u200F بالعالم\u061C" });
    assert.deepEqual(check("tab\there\nnew"), { ok: true, value: "tab\there\nnew" });
    assert.deepEqual(check("<b>bold</b> & [link](x)"), { ok: true, value: "<b>bold</b> & [link](x)" }, "markup is not interpreted or altered");
  });

  it("rejects blank, non-string, over-long and control-character text with a specific code", () => {
    assert.deepEqual(normalizeMessageText("   \n\t "), { ok: false, error: "MESSAGE_REQUIRED" });
    for (const value of [undefined, null, 42, {}, []]) assert.deepEqual(normalizeMessageText(value), { ok: false, error: "MESSAGE_REQUIRED" });
    assert.equal(normalizeMessageText("x".repeat(2000)).ok, true);
    assert.deepEqual(normalizeMessageText("x".repeat(2001)), { ok: false, error: "MESSAGE_TOO_LONG" });
    for (const bad of ["a\u0000b", "a\u001Bb", "a\u007Fb", "a\u0085b", "a\u0008b"]) assert.deepEqual(normalizeMessageText(bad), { ok: false, error: "INVALID_CHARACTERS" }, JSON.stringify(bad));
  });

  it("normalizes subjects to one line of 3 to 120 characters", () => {
    assert.deepEqual(normalizeSubject("  Where   is\nmy order? "), { ok: true, value: "Where is my order?" });
    assert.deepEqual(normalizeSubject("ab"), { ok: false, error: "SUBJECT_TOO_SHORT" });
    assert.deepEqual(normalizeSubject("   "), { ok: false, error: "SUBJECT_REQUIRED" });
    assert.deepEqual(normalizeSubject(7), { ok: false, error: "SUBJECT_REQUIRED" });
    assert.equal(normalizeSubject("x".repeat(120)).ok, true);
    assert.deepEqual(normalizeSubject("x".repeat(121)), { ok: false, error: "SUBJECT_TOO_LONG" });
    assert.deepEqual(normalizeSubject("bad\u0000subject"), { ok: false, error: "INVALID_CHARACTERS" });
  });

  it("parses the create input and reports every field error at once", () => {
    const ok = parseCreateConversationInput({ subject: " Hello ", category: "PAYMENT", relatedOrderId: "", content: "Hi", idempotencyKey: UUID_A });
    assert.deepEqual(ok, { ok: true, data: { subject: "Hello", category: "PAYMENT", relatedOrderId: null, content: "Hi", idempotencyKey: UUID_A } });
    const withOrder = parseCreateConversationInput({ subject: "Hello", category: "ORDER", relatedOrderId: UUID_B, content: "Hi", idempotencyKey: UUID_A });
    assert.equal(withOrder.ok && withOrder.data.relatedOrderId, UUID_B);
    const bad = parseCreateConversationInput({ subject: "", category: "NOPE", relatedOrderId: "x", content: "", idempotencyKey: "k" });
    assert.deepEqual(bad, { ok: false, fieldErrors: { subject: "SUBJECT_REQUIRED", content: "MESSAGE_REQUIRED", category: "INVALID_CATEGORY", relatedOrderId: "INVALID_ORDER", idempotencyKey: "INVALID_KEY" } });
    assert.equal(parseCreateConversationInput({}).ok, false);
    for (const category of SUPPORT_CATEGORIES) assert.equal(parseCreateConversationInput({ subject: "Hello", category, content: "Hi", idempotencyKey: UUID_A }).ok, true);
  });

  it("parses replies, ids and status changes strictly", () => {
    assert.equal(parseReplyInput({ conversationId: UUID_A, content: "Hi", idempotencyKey: UUID_B }).ok, true);
    assert.deepEqual(parseReplyInput({ conversationId: "nope", content: " ", idempotencyKey: "nope" }), { ok: false, fieldErrors: { conversationId: "INVALID_ID", content: "MESSAGE_REQUIRED", idempotencyKey: "INVALID_KEY" } });
    assert.equal(parseConversationId(UUID_A), UUID_A);
    for (const bad of ["", "x", "' OR 1=1", `${UUID_A}0`, null, undefined, 5]) assert.equal(parseConversationId(bad), null, String(bad));
    assert.deepEqual(parseStatusInput({ conversationId: UUID_A, status: "RESOLVED" }), { ok: true, data: { conversationId: UUID_A, to: "RESOLVED" } });
    assert.equal(parseStatusInput({ conversationId: UUID_A, status: "DELETED" }).ok, false);
    assert.equal(parseStatusInput({ conversationId: "x", status: "OPEN" }).ok, false);
  });

  it("falls back to safe defaults for a malformed inbox query and bounds the search term", () => {
    const plain = (value: object) => JSON.parse(JSON.stringify(value)); // zod leaves absent optional keys out; compare by content
    assert.deepEqual(plain(adminInboxQuerySchema.parse({})), { view: "all", q: "" });
    const junk = adminInboxQuerySchema.parse({ view: "everything", q: 42, unread: "yes", cursor: "x".repeat(500) });
    assert.deepEqual(plain(junk), { view: "all", q: "" });
    assert.equal(adminInboxQuerySchema.parse({ view: "closed", unread: "1" }).unread, "1");
    const q = adminInboxQuerySchema.parse({ q: `  a\u0000b\n\tc ${"z".repeat(300)}` }).q;
    assert.ok(q.length <= 100);
    assert.equal(/[\u0000-\u001F]/.test(q), false);
    assert.equal(escapeLike("50%_\\x"), "50\\%\\_\\\\x");
  });
});

describe("Phase 8 idempotency payload hash", () => {
  const create = { op: "create", subject: "S", category: "ORDER", relatedOrderId: null, content: "C" } as const;
  it("is deterministic and sensitive to every field", () => {
    assert.match(payloadHash(create), /^[0-9a-f]{64}$/);
    assert.equal(payloadHash(create), payloadHash({ ...create }));
    for (const change of [{ subject: "S2" }, { category: "OTHER" }, { relatedOrderId: UUID_A }, { content: "C2" }]) assert.notEqual(payloadHash({ ...create, ...change }), payloadHash(create), JSON.stringify(change));
  });
  it("cannot be confused between fields or operations", () => {
    assert.notEqual(payloadHash({ ...create, subject: "ab", content: "c" }), payloadHash({ ...create, subject: "a", content: "bc" }));
    assert.notEqual(payloadHash({ op: "reply", conversationId: UUID_A, content: "C" }), payloadHash({ op: "reply", conversationId: UUID_B, content: "C" }));
    assert.notEqual(payloadHash({ op: "reply", conversationId: UUID_A, content: "C" }), payloadHash({ ...create, content: "C" }));
    assert.equal(payloadHash({ op: "reply", conversationId: UUID_A.toUpperCase(), content: "C" }), payloadHash({ op: "reply", conversationId: UUID_A, content: "C" }), "ids are case-insensitive");
    assert.notEqual(payloadHash({ ...create, content: "é" }), payloadHash({ ...create, content: "e" }));
  });
});

describe("Phase 8 cursors and polling windows", () => {
  it("round-trips a conversation cursor and rejects anything else", () => {
    const cursor = { lastMessageAt: new Date("2026-12-17T10:00:00.123Z"), id: UUID_A };
    const decoded = decodeConversationCursor(encodeConversationCursor(cursor));
    assert.equal(decoded?.id, UUID_A);
    assert.equal(decoded?.lastMessageAt.toISOString(), "2026-12-17T10:00:00.123Z");
    for (const bad of [undefined, null, "", "%%%", "abc", 5, {}, Buffer.from('{"id":"x"}').toString("base64url")]) assert.equal(decodeConversationCursor(bad), null, String(bad));
  });

  it("parses afterSeq / beforeSeq as mutually exclusive non-negative integers", () => {
    const parse = (query: string) => parseMessageWindow(new URLSearchParams(query));
    assert.deepEqual(parse(""), { ok: true, window: {} });
    assert.deepEqual(parse("afterSeq=0"), { ok: true, window: { afterSeq: 0 } });
    assert.deepEqual(parse("afterSeq=41"), { ok: true, window: { afterSeq: 41 } });
    assert.deepEqual(parse("beforeSeq=7"), { ok: true, window: { beforeSeq: 7 } });
    for (const bad of ["afterSeq=-1", "afterSeq=1.5", "afterSeq=abc", "afterSeq=", "beforeSeq=0", "afterSeq=1&beforeSeq=2", "afterSeq=1234567890", "afterSeq=1e3"]) assert.deepEqual(parse(bad), { ok: false }, bad);
  });
});

describe("Phase 8 results and client helpers", () => {
  it("marks only UNAVAILABLE and RATE_LIMITED as retryable", () => {
    const codes: SupportErrorCode[] = ["VALIDATION", "NOT_FOUND", "FORBIDDEN", "RATE_LIMITED", "CONVERSATION_CLOSED", "INVALID_TRANSITION", "IDEMPOTENCY_CONFLICT", "ORDER_NOT_FOUND", "UNAVAILABLE"];
    assert.deepEqual(codes.filter((code) => { const r = supportFail(code); return !r.ok && r.retryable; }), ["RATE_LIMITED", "UNAVAILABLE"]);
    assert.deepEqual(supportOk(5), { ok: true, data: 5 });
  });

  it("creates version 4 UUID idempotency keys, with a fallback when randomUUID is missing", () => {
    const v4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    assert.match(newIdempotencyKey(), v4);
    assert.equal(new Set(Array.from({ length: 200 }, newIdempotencyKey)).size, 200);
    const original = Object.getOwnPropertyDescriptor(globalThis, "crypto");
    try {
      Object.defineProperty(globalThis, "crypto", { value: { getRandomValues: (a: Uint8Array) => { a.fill(255); return a; } }, configurable: true });
      assert.match(newIdempotencyKey(), v4);
      Object.defineProperty(globalThis, "crypto", { value: undefined, configurable: true });
      assert.match(newIdempotencyKey(), v4, "even without any crypto API");
    } finally {
      if (original) Object.defineProperty(globalThis, "crypto", original);
    }
  });

  it("maps every error and field-error code to a localized sentence in both languages", () => {
    const codes: SupportErrorCode[] = ["VALIDATION", "NOT_FOUND", "FORBIDDEN", "RATE_LIMITED", "CONVERSATION_CLOSED", "INVALID_TRANSITION", "IDEMPOTENCY_CONFLICT", "ORDER_NOT_FOUND", "UNAVAILABLE"];
    const fields: SupportFieldError[] = ["SUBJECT_REQUIRED", "SUBJECT_TOO_SHORT", "SUBJECT_TOO_LONG", "MESSAGE_REQUIRED", "MESSAGE_TOO_LONG", "INVALID_CHARACTERS", "INVALID_CATEGORY", "INVALID_ORDER", "INVALID_ID", "INVALID_KEY", "INVALID_STATUS"];
    for (const locale of ["en", "ar"] as const) {
      const t = getTranslations(locale) as unknown as Record<string, string>;
      const seen = new Set<string>();
      for (const code of codes) { const text = supportErrorText(t, code); assert.ok(text && text !== code, `${locale} ${code}`); seen.add(text); }
      assert.equal(seen.size, codes.length, `${locale}: every error code has its own sentence`);
      for (const field of fields) assert.ok(supportFieldText(t, field), `${locale} ${field}`);
      assert.equal(supportFieldText(t, undefined), null);
      assert.equal(supportErrorText(t, "SOMETHING_NEW" as SupportErrorCode), t.supportErrUnavailable, "an unknown code falls back to the generic retry text, never raw server text");
    }
  });

  it("keeps drafts in sessionStorage defensively", () => {
    const store = new Map<string, string>();
    const fake = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
    const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
    try {
      Object.defineProperty(globalThis, "sessionStorage", { value: fake, configurable: true, writable: true });
      assert.equal(readDraft("a"), null);
      writeDraft("a", { text: "hello", key: UUID_A, subject: "S", category: "ORDER", orderId: UUID_B });
      assert.deepEqual(readDraft("a"), { text: "hello", key: UUID_A, subject: "S", category: "ORDER", orderId: UUID_B });
      writeDraft("b", { text: "x".repeat(5000), key: UUID_A });
      assert.equal(readDraft("b")?.text.length, 2000, "an oversized stored draft is truncated on read");
      clearDraft("a");
      assert.equal(readDraft("a"), null);
      store.set("nexora:support-draft:c", "{not json");
      assert.equal(readDraft("c"), null, "corrupt JSON is ignored");
      store.set("nexora:support-draft:d", JSON.stringify({ text: 5, key: UUID_A }));
      assert.equal(readDraft("d"), null, "a wrongly shaped draft is ignored");
      const throwing = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("full"); }, removeItem() { throw new Error("blocked"); } };
      Object.defineProperty(globalThis, "sessionStorage", { value: throwing, configurable: true, writable: true });
      assert.equal(readDraft("a"), null);
      assert.doesNotThrow(() => { writeDraft("a", { text: "x", key: UUID_A }); clearDraft("a"); });
    } finally {
      if (original) Object.defineProperty(globalThis, "sessionStorage", original); else delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
    }
  });
});

describe("Phase 8 notification definitions", () => {
  it("builds stable, content-free drafts tied to persisted ids", () => {
    const message = buildNotificationDraft(UUID_A, { type: "SUPPORT_MESSAGE_RECEIVED", conversationId: UUID_B, messageId: "33333333-3333-4333-8333-333333333333", category: "PAYMENT", isNew: true });
    assert.deepEqual([message.audience, message.dedupeKey, message.resourceType, message.orderId, message.essential], ["ADMIN", "support:33333333-3333-4333-8333-333333333333:received", "SUPPORT_CONVERSATION", null, true]);
    assert.deepEqual(message.params, { category: "PAYMENT", isNew: true });
    const reply = buildNotificationDraft(UUID_A, { type: "SUPPORT_REPLY_RECEIVED", conversationId: UUID_B, messageId: "33333333-3333-4333-8333-333333333333" });
    assert.deepEqual([reply.audience, reply.dedupeKey, reply.params], ["CUSTOMER", "support:33333333-3333-4333-8333-333333333333:reply", {}]);
    const status = buildNotificationDraft(UUID_A, { type: "SUPPORT_STATUS_CHANGED", conversationId: UUID_B, auditEventId: "44444444-4444-4444-8444-444444444444", status: "RESOLVED" });
    assert.deepEqual([status.audience, status.dedupeKey, status.params], ["CUSTOMER", "support:44444444-4444-4444-8444-444444444444:status", { status: "RESOLVED" }]);
    assert.equal(NOTIFICATION_AUDIENCE_OF.SUPPORT_MESSAGE_RECEIVED, "ADMIN");
    assert.equal(NOTIFICATION_AUDIENCE_OF.SUPPORT_REPLY_RECEIVED, "CUSTOMER");
  });

  it("refuses parameters that could carry content or an unlisted status", () => {
    const base = { conversationId: UUID_B, messageId: "33333333-3333-4333-8333-333333333333" };
    assert.throws(() => buildNotificationDraft(UUID_A, { type: "SUPPORT_MESSAGE_RECEIVED", ...base, category: "REFUND" as never, isNew: true }));
    assert.throws(() => buildNotificationDraft(UUID_A, { type: "SUPPORT_STATUS_CHANGED", conversationId: UUID_B, auditEventId: base.messageId, status: "WAITING_FOR_CUSTOMER" as never }));
    assert.throws(() => buildNotificationDraft("not-a-uuid", { type: "SUPPORT_REPLY_RECEIVED", ...base }));
    assert.throws(() => buildNotificationDraft(UUID_A, { type: "SUPPORT_REPLY_RECEIVED", conversationId: "x", messageId: base.messageId }));
  });

  it("links to the audience's own conversation page and nothing else", () => {
    const params = {};
    assert.equal(notificationHref({ audience: "CUSTOMER", resourceType: "SUPPORT_CONVERSATION", resourceId: UUID_B, params }), `/account/support/${UUID_B}`);
    assert.equal(notificationHref({ audience: "ADMIN", resourceType: "SUPPORT_CONVERSATION", resourceId: UUID_B, params }), `/admin/support/${UUID_B}`);
    assert.equal(notificationHref({ audience: "ADMIN", resourceType: "SUPPORT_CONVERSATION", resourceId: "../../evil", params }), null);
  });
});

describe("Phase 8 localization", () => {
  const phase8Keys = (file: string) => [...read(file).split("// ---- Phase 8: customer support ----")[1].matchAll(/^  ([A-Za-z0-9]+):/gm)].map((match) => match[1]);
  const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort().join(",");

  it("has every Phase 8 string in English and Arabic, with the same placeholders, and no untranslated copies", () => {
    const en = getTranslations("en") as unknown as Record<string, string>;
    const ar = getTranslations("ar") as unknown as Record<string, string>;
    const keys = phase8Keys("lib/i18n-dictionaries/en.ts");
    assert.ok(keys.length >= 130, `expected the Phase 8 block, found ${keys.length} keys`);
    assert.deepEqual(phase8Keys("lib/i18n-dictionaries/ar.ts"), keys, "the Arabic block has the same keys in the same order");
    for (const key of keys) {
      assert.ok(en[key]?.trim(), `en ${key}`);
      assert.ok(ar[key]?.trim(), `ar ${key}`);
      assert.equal(placeholders(ar[key]), placeholders(en[key]), `placeholders of ${key}`);
      if (/[A-Za-z]{4,}/.test(en[key].replace(/\{\w+\}/g, ""))) assert.match(ar[key], /[\u0600-\u06FF]/, `${key} must be translated, not copied`);
    }
  });

  it("labels every status and category in both languages", () => {
    for (const locale of ["en", "ar"] as const) {
      const labels = SUPPORT_STATUSES.map((status) => enumLabel(locale, "conversationStatus", status));
      assert.equal(new Set(labels).size, SUPPORT_STATUSES.length, `${locale} statuses are distinct`);
      for (const label of labels) assert.ok(label && !/^[A-Z_]+$/.test(label), `${locale} ${label}`);
      for (const category of SUPPORT_CATEGORIES) assert.ok(!/^[A-Z_]+$/.test(enumLabel(locale, "supportCategory", category)), `${locale} ${category}`);
    }
  });

  it("makes no response-time promise, and keeps the existing published support hours unchanged", () => {
    for (const locale of ["en", "ar"] as const) {
      const t = getTranslations(locale) as unknown as Record<string, string>;
      assert.equal("supportReplyWithinDay" in t, false);
      assert.equal("supportClosedNote" in t, false, "the old 'sending a message will reopen it' text is wrong now");
      for (const [key, text] of Object.entries(t)) if (key.startsWith("support") || key.startsWith("notifSupport")) assert.doesNotMatch(text, /within (a|one|an?) (day|hour)|24 hours|typically repl|خلال (يوم|ساعة|24)/i, key);
    }
    assert.equal(SUPPORT_AUTO_REPLY_HOURS.en, "Monday to Friday, 9:00 AM–6:00 PM (EET)");
    assert.ok(SUPPORT_AUTO_REPLY_HOURS.ar.length > 10);
  });

  it("polls no faster than every 15 s (thread) and 60 s (badges)", () => {
    assert.ok(SUPPORT_THREAD_POLL_INTERVAL_MS >= 15_000);
    assert.ok(SUPPORT_BADGE_POLL_INTERVAL_MS >= 60_000);
  });
});

describe("Phase 8 source guards", () => {
  const supportFiles = [...walk("lib/support"), ...walk("components/support"), ...walk("app/api/support"), ...walk("app/(root)/account/support"), ...walk("app/(root)/admin/support"), "lib/actions/support.actions.ts", "components/admin/support-nav-badge.tsx"];

  it("keeps human support separate from the AI assistant", () => {
    for (const file of supportFiles) {
      const source = read(file);
      assert.doesNotMatch(source, /from\s+["'][^"']*(\/ai\/|\/ai["']|assistant|ollama)/i, `${file} must not import AI code`);
      assert.doesNotMatch(source, /\bAiConversation\b|\bAiMessage\b|\bollama\b|\/api\/ai\//i, `${file} must not reference the AI tables, Ollama or AI routes`);
    }
    // Track B (AI) tables are not part of this baseline; if they are merged later they must stay unrelated to support.
    const blocks = [...read("prisma/schema.prisma").matchAll(/^model (\w+) \{[\s\S]*?^\}/gm)].map((match) => ({ name: match[1], text: match[0] }));
    assert.ok(blocks.some((block) => block.name === "SupportConversation"));
    for (const block of blocks) {
      if (/^Ai[A-Z]/.test(block.name)) assert.doesNotMatch(block.text, /Support/, `${block.name} must not be linked to support`);
      if (/^Support/.test(block.name)) assert.doesNotMatch(block.text, /\bAi[A-Z]\w*/, `${block.name} must not be linked to AI tables`);
    }
  });

  it("never writes an automatic or fake administrator reply", () => {
    const actions = read("lib/actions/support.actions.ts");
    assert.doesNotMatch(actions, /buildAutoReplyMessage|supportMessage\.create|findFirst\(\{\s*where:\s*\{\s*role:\s*"ADMIN"/);
    const serviceSource = read("lib/support/service.ts");
    assert.equal((serviceSource.match(/senderRole:\s*role|senderRole: "CUSTOMER"/g) ?? []).length >= 1, true);
    for (const file of walk("lib").concat(walk("app"), walk("components")).filter((f) => /\.(ts|tsx)$/.test(f) && f !== "lib/support.ts" && !f.includes("generated"))) {
      assert.doesNotMatch(read(file), /\bbuildAutoReplyMessage\b/, `${file} must not use the retired auto-reply builder`);
    }
  });

  it("authorizes inside every Server Action and every route", () => {
    const actions = read("lib/actions/support.actions.ts");
    assert.match(actions, /^"use server";/);
    const exported = [...actions.matchAll(/^export (async function|function|const|type|class)\s+(\w+)/gm)];
    for (const [, kind, name] of exported) assert.ok(kind === "async function" || kind === "type", `"use server" files may export only async functions (found ${kind} ${name})`);
    const bodies = actions.split(/^export async function /m).slice(1);
    assert.equal(bodies.length, 6);
    for (const body of bodies) {
      const name = body.slice(0, body.indexOf("("));
      assert.match(body, /await (getAdminActorId|customerId)\(\)/, `${name} must resolve its own actor`);
      assert.match(body, /if \(!(adminId|userId)\) return supportFail\("FORBIDDEN"\)/, `${name} must refuse anonymous callers`);
      assert.match(body, /limited\(/, `${name} must be rate limited`);
    }
    for (const file of ["app/api/support/admin/conversations/route.ts", "app/api/support/admin/conversations/[id]/route.ts"]) assert.match(read(file), /getAdminActorId\(\)/, file);
    for (const file of ["app/api/support/conversation/route.ts", "app/api/support/conversation/[id]/route.ts"]) assert.match(read(file), /auth\(\)[\s\S]*isUuidString/, file);
    for (const file of walk("app/api/support").filter((f) => f.endsWith("route.ts"))) {
      assert.match(read(file), /NO_STORE/, `${file} must send Cache-Control: no-store`);
      assert.match(read(file), /consumeRateLimit/, `${file} must be rate limited`);
    }
    for (const file of ["app/(root)/admin/support/page.tsx", "app/(root)/admin/support/[id]/page.tsx"]) assert.match(read(file), /await requireAdminPage\(\)/, file);
  });

  it("renders text safely and never injects markup", () => {
    for (const file of supportFiles.filter((f) => f.endsWith(".tsx"))) {
      const source = read(file);
      assert.doesNotMatch(source, /dangerouslySetInnerHTML|\.innerHTML|insertAdjacentHTML|document\.write/, file);
      assert.doesNotMatch(source, /from\s+["'](react-markdown|marked|markdown-it|remark[\w-]*|rehype[\w-]*|sanitize-html|dompurify|isomorphic-dompurify)["']/, `${file} must not import a Markdown/HTML renderer`);
    }
    const thread = read("components/support/support-thread.tsx");
    assert.match(thread, /whitespace-pre-wrap/);
    assert.match(thread, /dir="auto"/, "mixed Arabic/Latin messages align by their own direction");
  });

  it("never logs message text and never returns exception text", () => {
    const serviceSource = read("lib/support/service.ts");
    for (const [, args] of serviceSource.matchAll(/console\.(?:error|warn|info|log)\(([^)]*)\)/g)) assert.doesNotMatch(args, /content|body|message\b/i, `console call logs: ${args}`);
    assert.doesNotMatch(read("lib/actions/support.actions.ts"), /console\./);
    for (const file of walk("app/api/support")) assert.doesNotMatch(read(file), /console\.|error\.message|\.stack/, file);
  });
});

describe("Phase 8 migrations", () => {
  const folders = readdirSync(path.join(root, "prisma/migrations")).filter((name) => /^\d{14}_/.test(name)).sort();
  const types = "20261217090000_support_types";
  const model = "20261217091000_support_customer_conversations";

  it("adds two ordered, additive migrations after the Phase 7 ones, and never edits older ones", () => {
    assert.deepEqual(folders.slice(folders.indexOf("20261216091000_notification_infrastructure")), ["20261216091000_notification_infrastructure", types, model]);
    const sql = read(`prisma/migrations/${model}/migration.sql`);
    assert.doesNotMatch(sql, /DROP\s+TABLE|DROP\s+COLUMN|TRUNCATE|DELETE\s+FROM/i, "no data or column is ever dropped");
    assert.match(sql, /BEGIN|SupportMessage_append_only/);
  });

  it("keeps enum additions in their own file so the new values are committed before anything uses them", () => {
    const typesSql = read(`prisma/migrations/${types}/migration.sql`);
    assert.match(typesSql, /ALTER TYPE/);
    assert.doesNotMatch(typesSql, /CREATE TABLE|ALTER TABLE|CREATE INDEX|UPDATE /i);
    for (const value of ["WAITING_FOR_CUSTOMER", "RESOLVED", "SUPPORT_MESSAGE_RECEIVED", "SUPPORT_REPLY_RECEIVED", "SUPPORT_STATUS_CHANGED", "SUPPORT_CONVERSATION"]) assert.match(typesSql, new RegExp(`'${value}'`));
  });
});
