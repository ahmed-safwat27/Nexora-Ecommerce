import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildAutoReplyMessage, buildMessagePreview, formatSupportTime, SUPPORT_AUTO_REPLY_HOURS } from "../lib/support";
import { conversationIdSchema, supportMessageContentSchema } from "../lib/validators";

describe("buildMessagePreview", () => {
  it("collapses internal whitespace and newlines into a single line", () => {
    assert.equal(buildMessagePreview({ content: "Hello\n\n  there,   friend" }), "Hello there, friend");
  });

  it("returns short content unchanged", () => {
    assert.equal(buildMessagePreview({ content: "Where is my order?" }), "Where is my order?");
  });

  it("truncates long content with an ellipsis at the configured length", () => {
    const long = "a".repeat(200);
    const preview = buildMessagePreview({ content: long }, 120);
    assert.equal(preview.length, 120);
    assert.ok(preview.endsWith("…"));
  });
});

describe("formatSupportTime", () => {
  const now = new Date("2026-08-22T12:00:00.000Z");

  it("reports very recent messages as just now", () => {
    assert.equal(formatSupportTime("2026-08-22T11:59:40.000Z", now), "Just now");
  });

  it("reports minute-scale gaps in minutes", () => {
    assert.equal(formatSupportTime("2026-08-22T11:55:00.000Z", now), "5 minutes ago");
  });

  it("reports day-scale gaps in days", () => {
    assert.equal(formatSupportTime("2026-08-20T12:00:00.000Z", now), "2 days ago");
  });
});

describe("supportMessageContentSchema", () => {
  it("rejects empty or whitespace-only content", () => {
    assert.equal(supportMessageContentSchema.safeParse("").success, false);
    assert.equal(supportMessageContentSchema.safeParse("   ").success, false);
  });

  it("trims surrounding whitespace", () => {
    const result = supportMessageContentSchema.safeParse("  Hi there  ");
    assert.equal(result.success, true);
    if (result.success) assert.equal(result.data, "Hi there");
  });

  it("rejects content over the 2000-character limit", () => {
    assert.equal(supportMessageContentSchema.safeParse("a".repeat(2001)).success, false);
    assert.equal(supportMessageContentSchema.safeParse("a".repeat(2000)).success, true);
  });
});

describe("buildAutoReplyMessage", () => {
  it("uses the shared support-hours policy and keeps a clear next-step message", () => {
    const reply = buildAutoReplyMessage({
      customerName: "Aisha",
      conversationStatus: "OPEN",
      supportHours: SUPPORT_AUTO_REPLY_HOURS,
      locale: "en",
    });

    assert.match(reply, /Aisha/);
    assert.match(reply, /support/);
    assert.match(reply, /response/);
    assert.match(reply, /Mon|Tue|Wed|Thu|Fri|Sat|Sun/);
  });

  it("switches to Arabic wording when requested", () => {
    const reply = buildAutoReplyMessage({
      customerName: "Aisha",
      conversationStatus: "OPEN",
      supportHours: SUPPORT_AUTO_REPLY_HOURS,
      locale: "ar",
    });

    assert.match(reply, /أو|سنعالج|من/);
  });
});

describe("conversationIdSchema", () => {
  it("accepts a UUID and rejects anything else", () => {
    assert.equal(conversationIdSchema.safeParse("550e8400-e29b-41d4-a716-446655440000").success, true);
    assert.equal(conversationIdSchema.safeParse("not-a-uuid").success, false);
    assert.equal(conversationIdSchema.safeParse("").success, false);
  });
});
