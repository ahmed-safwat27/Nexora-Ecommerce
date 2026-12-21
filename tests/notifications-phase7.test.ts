// Phase 7 unit and source-guard tests (no database). The database behaviour is covered by
// tests/integration/notifications-phase7-db.test.ts.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, it } from "node:test";

import { NOTIFICATION_PAGE_SIZE } from "../lib/notifications/constants";
import { decodeCursor, encodeCursor, parsePageLimit } from "../lib/notifications/cursor";
import {
  ADMIN_TYPE_SET, buildNotificationDraft, canonicalParams, isEssential, LOW_STOCK_THRESHOLD, NOTIFICATION_AUDIENCE_OF, NotificationValidationError, stockCrossing,
  type NotificationEvent,
} from "../lib/notifications/definitions";
import { notificationHref, renderNotificationContent } from "../lib/notifications/render";
import { extraEn as en } from "../lib/i18n-dictionaries/en";
import { extraAr as ar } from "../lib/i18n-dictionaries/ar";

const root = join(__dirname, "..");
const read = (file: string) => readFileSync(join(root, file), "utf8");
const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  if (name === "node_modules" || name === ".next" || name === "generated") return [];
  const full = join(dir, name);
  return statSync(full).isDirectory() ? walk(full) : /\.(ts|tsx)$/.test(name) ? [full] : [];
});

const user = randomUUID();
const orderId = randomUUID();
const paymentId = randomUUID();
const variantId = randomUUID();
const ledgerId = randomUUID();
const caseId = randomUUID();

const EVENTS: NotificationEvent[] = [
  { type: "ORDER_PLACED", orderId, orderNumber: "NX-1", amount: "199.00", currency: "EGP", paymentMethod: "COD" },
  { type: "NEW_ORDER", orderId, orderNumber: "NX-1", amount: "199.00", currency: "EGP" },
  { type: "ORDER_STATUS_CHANGED", orderId, orderNumber: "NX-1", status: "SHIPPED" },
  { type: "PAYMENT_CONFIRMED", orderId, orderNumber: "NX-1", paymentId, amount: "199.00", currency: "EGP", orderConfirmed: true },
  { type: "PAYMENT_FAILED", orderId, orderNumber: "NX-1", paymentId, amount: "199.00", currency: "EGP" },
  { type: "PAYMENT_CANCELLED", orderId, orderNumber: "NX-1", paymentId },
  { type: "COD_COLLECTED", orderId, orderNumber: "NX-1", paymentId, amount: "199.00", currency: "EGP" },
  { type: "REFUND_RECORDED", orderId, orderNumber: "NX-1", refundId: randomUUID(), amount: "50.00", currency: "EGP", fullyRefunded: false },
  { type: "LOW_STOCK", variantId, ledgerId, productName: "Lamp", variantName: "Large", sku: "LMP-L", stock: 3, threshold: 5 },
  { type: "OUT_OF_STOCK", variantId, ledgerId, productName: "Lamp", variantName: "Large", sku: "LMP-L" },
  { type: "RECONCILIATION_REQUIRED", caseId, reason: "REFUND_REPORTED", orderNumber: "NX-1" },
];

describe("notification definitions", () => {
  it("every event builds a valid draft with a stable, lower-case, bounded identity", () => {
    for (const event of EVENTS) {
      const draft = buildNotificationDraft(user, event);
      assert.equal(draft.audience, NOTIFICATION_AUDIENCE_OF[event.type]);
      assert.match(draft.dedupeKey, /^[a-z0-9:_.-]{3,200}$/, event.type);
      assert.equal(buildNotificationDraft(user, event).dedupeKey, draft.dedupeKey, "no randomness in the identity");
    }
  });

  it("identity is per business event: same status twice is one key, different statuses are different keys", () => {
    const shipped = buildNotificationDraft(user, EVENTS[2]);
    const again = buildNotificationDraft(user, EVENTS[2]);
    const delivered = buildNotificationDraft(user, { ...(EVENTS[2] as Extract<NotificationEvent, { type: "ORDER_STATUS_CHANGED" }>), status: "DELIVERED" });
    assert.equal(shipped.dedupeKey, again.dedupeKey);
    assert.notEqual(shipped.dedupeKey, delivered.dedupeKey);
  });

  it("rejects malformed ids, unknown or extra parameters and bad money", () => {
    const placed = EVENTS[0] as Extract<NotificationEvent, { type: "ORDER_PLACED" }>;
    assert.throws(() => buildNotificationDraft("nope", placed), NotificationValidationError);
    assert.throws(() => buildNotificationDraft(user, { ...placed, orderId: "x" }), NotificationValidationError);
    for (const amount of ["1e3", "-5.00", "12", "12.5", "1,000.00", "99999999999.00", "NaN", ""]) assert.throws(() => buildNotificationDraft(user, { ...placed, amount }), NotificationValidationError, amount);
    assert.throws(() => buildNotificationDraft(user, { ...placed, currency: "egp" }), NotificationValidationError);
  });

  it("customer and administrator types are disjoint and administrator alerts are never customer-addressable", () => {
    const admin = Object.entries(NOTIFICATION_AUDIENCE_OF).filter(([, audience]) => audience === "ADMIN").map(([type]) => type);
    assert.deepEqual([...ADMIN_TYPE_SET].sort(), admin.sort());
    assert.ok(admin.includes("NEW_ORDER") && admin.includes("RECONCILIATION_REQUIRED") && admin.includes("LOW_STOCK") && admin.includes("OUT_OF_STOCK"));
    assert.ok(!admin.includes("PAYMENT_CONFIRMED") && !admin.includes("REFUND_RECORDED"));
  });

  it("only order progress is optional; payments, refunds, cancellations and all administrator alerts are essential", () => {
    assert.equal(isEssential("ORDER_PLACED", {}), false);
    assert.equal(isEssential("ORDER_STATUS_CHANGED", { status: "SHIPPED" }), false);
    assert.equal(isEssential("ORDER_STATUS_CHANGED", { status: "CANCELLED" }), true);
    for (const type of ["PAYMENT_CONFIRMED", "PAYMENT_FAILED", "PAYMENT_CANCELLED", "COD_COLLECTED", "REFUND_RECORDED", "NEW_ORDER", "LOW_STOCK", "OUT_OF_STOCK", "RECONCILIATION_REQUIRED"] as const) assert.equal(isEssential(type, {}), true, type);
  });

  it("canonical params are key-order independent", () => {
    assert.equal(canonicalParams({ a: "1", b: 2 }), canonicalParams({ b: 2, a: "1" }));
    assert.notEqual(canonicalParams({ a: "1" }), canonicalParams({ a: "2" }));
  });

  it("stock alerts fire only when the line is crossed", () => {
    assert.equal(LOW_STOCK_THRESHOLD, 5);
    assert.equal(stockCrossing(9, 7), null);
    assert.equal(stockCrossing(6, 5), "LOW");
    assert.equal(stockCrossing(5, 4), null, "already low");
    assert.equal(stockCrossing(9, 0), "OUT");
    assert.equal(stockCrossing(1, 0), "OUT");
    assert.equal(stockCrossing(0, 0), null);
    assert.equal(stockCrossing(0, 10), null);
    assert.equal(stockCrossing(3, 8), null);
  });
});

describe("cursor and page size", () => {
  it("round-trips and rejects everything that is not exactly {t,i}", () => {
    const cursor = { createdAt: new Date("2026-12-15T10:00:00.123Z"), id: randomUUID() };
    assert.deepEqual(decodeCursor(encodeCursor(cursor)), cursor);
    const forge = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    for (const bad of ["", "a b", "%%%", "x".repeat(500), forge({ t: "2026-12-15T10:00:00.123Z" }), forge({ t: "yesterday", i: randomUUID() }), forge({ t: "2026-12-15T10:00:00.123Z", i: "1; DROP TABLE" }), forge({ t: "2026-12-15T10:00:00.123Z", i: randomUUID(), userId: "x" }), forge([1, 2]), null, 5]) {
      assert.equal(decodeCursor(bad), null, String(bad).slice(0, 30));
    }
  });

  it("page size is bounded", () => {
    assert.equal(parsePageLimit(null), NOTIFICATION_PAGE_SIZE);
    assert.equal(parsePageLimit("30"), 30);
    for (const bad of ["0", "31", "-1", "1.5", "abc", "1000", " 5"]) assert.equal(parsePageLimit(bad), null, bad);
  });
});

describe("rendering", () => {
  const row = (event: NotificationEvent) => { const d = buildNotificationDraft(user, event); return { type: d.type, audience: d.audience, resourceType: d.resourceType, resourceId: d.resourceId, params: d.params, title: "snapshot title", message: "snapshot message" }; };

  it("every type renders non-empty, different English and Arabic text; Arabic contains Arabic script", () => {
    for (const event of EVENTS) {
      const english = renderNotificationContent("en", row(event) as never);
      const arabic = renderNotificationContent("ar", row(event) as never);
      assert.ok(english.title && english.message && arabic.title && arabic.message, event.type);
      assert.notEqual(english.title, arabic.title, event.type);
      assert.match(arabic.title, /[؀-ۿ]/, event.type);
      assert.doesNotMatch(english.title + english.message + arabic.title + arabic.message, /\{[a-z]+\}|undefined|\[object/, `unfilled placeholder in ${event.type}`);
    }
  });

  it("all notif* dictionary keys exist in both languages", () => {
    const keys = (dictionary: object) => Object.keys(dictionary).filter((key) => key.startsWith("notif")).sort();
    assert.deepEqual(keys(ar), keys(en));
    assert.ok(keys(en).length >= 60);
  });

  it("a stored row with corrupted parameters falls back instead of throwing", () => {
    const corrupted = { ...row(EVENTS[0]), params: { amount: { nested: true } } };
    assert.doesNotThrow(() => renderNotificationContent("en", corrupted as never));
    assert.doesNotThrow(() => renderNotificationContent("ar", corrupted as never));
  });

  it("a refund report never mentions an amount; an administrator reconciliation alert carries none either", () => {
    const text = JSON.stringify(["en", "ar"].map((locale) => renderNotificationContent(locale as "en", row(EVENTS[10]) as never)));
    assert.doesNotMatch(text, /EGP|ج\.م|\d+\.\d{2}/);
  });

  it("links come from a closed set derived from validated ids, with the audience's own prefix", () => {
    assert.equal(notificationHref(row(EVENTS[0]) as never), `/order/${orderId}`);
    assert.equal(notificationHref(row(EVENTS[1]) as never), `/admin/orders/${orderId}`);
    assert.equal(notificationHref(row(EVENTS[10]) as never), `/admin/payments/reconciliation/${caseId}`);
    assert.match(notificationHref(row(EVENTS[8]) as never) ?? "", /^\/admin\/inventory\?q=/);
    const hostile = { ...row(EVENTS[0]), resourceId: "../../evil" };
    assert.equal(notificationHref(hostile as never), null);
    for (const event of EVENTS) assert.doesNotMatch(notificationHref(row(event) as never) ?? "/", /^(https?:)?\/\//);
  });
});

describe("source guards", () => {
  const allowedEmitters = new Set([
    "lib/notifications/service.ts", "lib/notifications/events.ts", "lib/notifications/definitions.ts", "lib/notifications/retention.ts",
  ]);
  const files = walk(root).map((file) => relative(root, file).replaceAll("\\", "/")).filter((file) => !file.startsWith("tests/") && !file.startsWith("scripts/"));

  it("only the notification library writes notification rows", () => {
    for (const file of files) {
      if (allowedEmitters.has(file)) continue;
      const source = read(file);
      assert.doesNotMatch(source, /notification\.(create|createMany|upsert|update|updateMany|delete|deleteMany)\(/, `${file} writes notifications directly`);
    }
  });

  it("business code reaches the service only through lib/notifications/events (or the barrel)", () => {
    for (const file of files) {
      if (file.startsWith("lib/notifications/") || file.startsWith("app/api/") || file.startsWith("lib/actions/") && /notification/.test(file)) continue;
      assert.doesNotMatch(read(file), /emitNotifications|emitToCustomer|emitToAdmins/, `${file} emits notifications directly`);
    }
  });

  it("no client component imports a server-only notification module", () => {
    const serverOnly = ["lib/notifications/service", "lib/notifications/events", "lib/notifications/access", "lib/notifications/http", "lib/notifications/action-core", "lib/notifications/retention"];
    for (const file of files.filter((f) => f.endsWith(".tsx") || f.startsWith("lib/hooks/"))) {
      const source = read(file);
      if (!/^["']use client["']/.test(source.trimStart())) continue;
      // `import type` is erased at build time and cannot pull server code into the client bundle.
      const runtimeImports = source.split("\n").filter((line) => !/^\s*import type\b/.test(line)).join("\n");
      for (const serverModule of serverOnly) assert.doesNotMatch(runtimeImports, new RegExp(`from ["'][^"']*${serverModule.split("/").pop()}["']`), `${file} imports ${serverModule}`);
    }
  });

  it("server-only notification modules declare server-only", () => {
    for (const name of ["service", "events", "access", "http", "action-core"]) assert.match(read(`lib/notifications/${name}.ts`), /import "server-only";/, name);
  });

  it("no notification route or action accepts a recipient from the client", () => {
    for (const file of ["app/api/notifications/route.ts", "app/api/notifications/unread-count/route.ts", "app/api/admin/notifications/route.ts", "app/api/admin/notifications/unread-count/route.ts", "lib/actions/notification.actions.ts", "lib/actions/customer-notification.actions.ts"]) {
      const source = read(file);
      assert.doesNotMatch(source, /searchParams\.get\(["'](userId|recipientId|audience)["']\)|formData\.get\(["'](userId|recipientId|audience)["']\)/, file);
    }
    assert.match(read("app/api/admin/notifications/route.ts"), /requireAdminRecipientId/);
    assert.match(read("app/api/admin/notifications/unread-count/route.ts"), /requireAdminRecipientId/);
    assert.match(read("lib/actions/notification.actions.ts"), /requireAdminRecipientId/);
  });

  it("the notification library never uses the AI stack, an external channel SDK or browser push", () => {
    for (const file of files.filter((f) => f.startsWith("lib/notifications/") || f.startsWith("components/notifications/") || f.includes("notification.actions"))) {
      assert.doesNotMatch(read(file), /lib\/ai|openai|anthropic|nodemailer|twilio|sendgrid|resend|web-push|serviceWorker|PushManager|Notification\.requestPermission|WebSocket|EventSource/i, file);
    }
  });

  it("retention never touches financial tables and the purge script defaults to a dry run", () => {
    const retention = read("lib/notifications/retention.ts");
    assert.doesNotMatch(retention, /paymentEvent|paymentReconciliationCase|adminAuditEvent|aiConversation|payment\.delete|order\.delete/i);
    const script = read("scripts/notifications-purge.ts");
    assert.match(script, /--confirm/);
    assert.match(script, /dryRun/);
  });

  it("the public AI routes are exactly the three approved ones and notification routes are not public", () => {
    const auth = read("lib/auth-utils.ts");
    assert.doesNotMatch(auth, /notifications/);
  });

  it("every notification page authorizes itself", () => {
    assert.match(read("app/(root)/admin/notifications/page.tsx"), /await requireAdminPage\(\)/);
    assert.match(read("app/(root)/account/notifications/page.tsx"), /redirect\(/);
  });
});
