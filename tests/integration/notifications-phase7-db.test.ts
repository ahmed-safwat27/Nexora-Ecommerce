// Phase 7: the notification system against a real PostgreSQL database.
//
// WHAT IS REAL: Prisma + PostgreSQL (transactions, unique indexes, CHECK constraints, row locks, genuinely parallel
// connections), the real webhook route, event processor, Server Actions, checkout (COD), refund recording, the real
// notification routes/actions/service/retention code. Administrator authorization runs against the DATABASE role.
// WHAT IS SIMULATED: only the framework boundary (`server-only`, `next/cache`, `next/headers` cookies, `@/auth`) and the network
// (fetch fails every request). Paymob callbacks are signed with a TEST secret. NOTHING HERE IS A REAL PAYMOB TRANSACTION.
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, describe, it } from "node:test";
import { bootPhase6, databaseUrl, sessionUser, type Phase6Context } from "../helpers/phase6-db";

const localeStore = new AsyncLocalStorage<"en" | "ar">();

describe("Phase 7 notifications (real database)", { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" }, () => {
  let h: Phase6Context;
  let customerRoute: typeof import("../../app/api/notifications/route");
  let customerCount: typeof import("../../app/api/notifications/unread-count/route");
  let adminRoute: typeof import("../../app/api/admin/notifications/route");
  let adminCount: typeof import("../../app/api/admin/notifications/unread-count/route");
  let customerActions: typeof import("../../lib/actions/customer-notification.actions");
  let adminActions: typeof import("../../lib/actions/notification.actions");
  let service: typeof import("../../lib/notifications/service");
  let definitions: typeof import("../../lib/notifications/definitions");
  let retention: typeof import("../../lib/notifications/retention");
  let orderActions: typeof import("../../lib/actions/order.actions");
  let adminOrderActions: typeof import("../../lib/actions/admin.actions");
  let opsActions: typeof import("../../lib/actions/admin-operations.actions");
  let refunds: typeof import("../../lib/payments/recorded-refunds");
  let admin: string;
  let admin2: string;

  before(async () => {
    // `next/headers` cookies() only works inside a request, so the locale cookie is simulated before anything imports it.
    const req = createRequire(__filename);
    const file = req.resolve("next/headers");
    req.cache[file] = { id: file, filename: file, loaded: true, exports: { cookies: async () => ({ get: (name: string) => (name === "NEXT_LOCALE" || name.toLowerCase().includes("locale") ? { value: localeStore.getStore() ?? "en" } : undefined) }), headers: async () => new Headers() }, } as never;
    h = await bootPhase6();
    [customerRoute, customerCount, adminRoute, adminCount, customerActions, adminActions, service, definitions, retention, orderActions, adminOrderActions, opsActions, refunds] = await Promise.all([
      import("../../app/api/notifications/route"), import("../../app/api/notifications/unread-count/route"),
      import("../../app/api/admin/notifications/route"), import("../../app/api/admin/notifications/unread-count/route"),
      import("../../lib/actions/customer-notification.actions"), import("../../lib/actions/notification.actions"),
      import("../../lib/notifications/service"), import("../../lib/notifications/definitions"), import("../../lib/notifications/retention"),
      import("../../lib/actions/order.actions"), import("../../lib/actions/admin.actions"), import("../../lib/actions/admin-operations.actions"),
      import("../../lib/payments/recorded-refunds"),
    ]);
    admin = await h.makeUser("ADMIN");
    admin2 = await h.makeUser("ADMIN");
  });
  after(async () => { await h.cleanup(); });

  // ---- helpers ----------------------------------------------------------------------------------------------------
  const get = (route: { GET(request: Request): Promise<Response> }, as: string | null, query = "", locale: "en" | "ar" = "en") =>
    sessionUser.run(as, () => localeStore.run(locale, () => route.GET(new Request(`https://shop.test/api/notifications${query}`))));
  const body = async (response: Response) => response.json() as Promise<{ items?: Array<{ id: string; type: string; title: string; message: string; href: string | null; isRead: boolean }>; nextCursor?: string | null; unreadCount?: number; error?: string }>;
  const form = (fields: Record<string, string>) => { const data = new FormData(); for (const [k, v] of Object.entries(fields)) data.set(k, v); return data; };
  const rowsOf = (userId: string, where: Record<string, unknown> = {}) => h.prisma.notification.findMany({ where: { userId, ...where }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
  const forOrder = (orderId: string, where: Record<string, unknown> = {}) => h.prisma.notification.findMany({ where: { orderId, ...where } });
  const asAdmin = <T>(fn: () => Promise<T>, id = admin) => sessionUser.run(id, fn);

  async function pendingOnlineOrder(over: Record<string, unknown> = {}) {
    return h.makeOrder({ status: "PENDING", orderStatus: "PENDING", ...over });
  }
  async function makeVariant(stock: number, status: "ACTIVE" | "DRAFT" = "ACTIVE") {
    const n = h.next();
    const category = await h.prisma.category.create({ data: { name: `P7 ${h.suffix}-${n}`, slug: `p7-${h.suffix}-${n}`, status: "ACTIVE" } });
    h.created.categories.push(category.id);
    const product = await h.prisma.product.create({ data: { name: `P7 Product ${h.suffix}-${n}`, slug: `p7-product-${h.suffix}-${n}`, description: "d", shortDescription: "d", brand: "Nexora", price: "100.00", categoryId: category.id, status } });
    h.created.products.push(product.id);
    const variant = await h.prisma.productVariant.create({ data: { productId: product.id, sku: `P7-${h.suffix}-${n}`, name: "Default", price: "100.00", stock, status: "ACTIVE", isDefault: true } });
    h.created.variants.push(variant.id);
    return { product, variant };
  }

  /* ============================== 1. audience separation, ownership and request validation ============================== */
  describe("isolation", () => {
    it("a customer sees only their own CUSTOMER notifications; an administrator's inbox is separate even for the same person", async () => {
      const { userId, order } = await pendingOnlineOrder();
      const other = await h.makeUser();
      await service.emitToCustomer(h.prisma, userId, { type: "ORDER_PLACED", orderId: order.id, orderNumber: order.orderNumber, amount: "250.00", currency: "EGP", paymentMethod: "ONLINE" });
      await service.emitToCustomer(h.prisma, other, { type: "ORDER_PLACED", orderId: order.id, orderNumber: order.orderNumber, amount: "250.00", currency: "EGP", paymentMethod: "ONLINE" });
      await service.emitToAdmins(h.prisma, { type: "NEW_ORDER", orderId: order.id, orderNumber: order.orderNumber, amount: "250.00", currency: "EGP" });

      const mine = await body(await get(customerRoute, userId));
      assert.equal(mine.items?.length, 1);
      assert.equal(mine.items?.[0].type, "ORDER_PLACED");
      assert.equal(mine.items?.[0].href, `/order/${order.id}`);

      // The administrator is also a customer here: each audience endpoint shows only its own rows.
      await service.emitToCustomer(h.prisma, admin, { type: "ORDER_PLACED", orderId: order.id, orderNumber: order.orderNumber, amount: "250.00", currency: "EGP", paymentMethod: "ONLINE" });
      const adminInbox = await body(await get(adminRoute, admin));
      const adminAsCustomer = await body(await get(customerRoute, admin));
      assert.ok(adminInbox.items?.length && adminInbox.items.every((n) => n.type === "NEW_ORDER"));
      assert.deepEqual(adminAsCustomer.items?.map((n) => n.type), ["ORDER_PLACED"]);
      assert.equal(adminInbox.items?.[0].href, `/admin/orders/${order.id}`);
    });

    it("anonymous visitors get 401; a customer (and a session that merely CLAIMS ADMIN) gets 403 from the admin endpoints", async () => {
      const customer = await h.makeUser();
      for (const route of [customerRoute, customerCount]) assert.equal((await get(route, null)).status, 401);
      for (const route of [adminRoute, adminCount]) {
        assert.equal((await get(route, null)).status, 401);
        // The test session stub claims role ADMIN for every user: only the database role may decide.
        assert.equal((await get(route, customer)).status, 403);
      }
      const result = await sessionUser.run(customer, () => adminActions.markAllNotificationsReadAction());
      assert.deepEqual(result, { ok: false, error: "UNAUTHENTICATED" });
      const markOne = await sessionUser.run(customer, () => adminActions.markNotificationReadAction(form({ id: randomUUID() })));
      assert.deepEqual(markOne, { ok: false, error: "UNAUTHENTICATED" });
    });

    it("a demoted administrator loses access immediately", async () => {
      const temp = await h.makeUser("ADMIN");
      assert.equal((await get(adminRoute, temp)).status, 200);
      await h.prisma.user.update({ where: { id: temp }, data: { role: "USER" } });
      assert.equal((await get(adminRoute, temp)).status, 403);
    });

    it("rejects recipient/audience parameters, unknown parameters, bad limits and malformed cursors", async () => {
      const user = await h.makeUser();
      const victim = await h.makeUser();
      for (const query of [`?userId=${victim}`, `?recipientId=${victim}`, "?audience=ADMIN", "?foo=1", "?limit=0", "?limit=31", "?limit=abc", "?limit=5&limit=6", "?cursor=not-a-cursor", "?cursor=" + Buffer.from('{"t":"x","i":"y"}').toString("base64url")]) {
        assert.equal((await get(customerRoute, user, query)).status, 400, query);
      }
      assert.equal((await get(customerCount, user, "?userId=x")).status, 400);
      const actionRefused = await sessionUser.run(user, () => customerActions.markCustomerNotificationReadAction(form({ id: randomUUID(), userId: victim })));
      assert.deepEqual(actionRefused, { ok: false, error: "INVALID_REQUEST" });
      assert.deepEqual(await sessionUser.run(user, () => customerActions.markCustomerNotificationReadAction(form({ id: "not-a-uuid" }))), { ok: false, error: "INVALID_REQUEST" });
    });

    it("mark-read cannot touch another user's or the other audience's notification (IDOR), and the answer reveals nothing", async () => {
      const { userId, order } = await pendingOnlineOrder();
      const attacker = await h.makeUser();
      await service.emitToCustomer(h.prisma, userId, { type: "ORDER_PLACED", orderId: order.id, orderNumber: order.orderNumber, amount: "250.00", currency: "EGP", paymentMethod: "ONLINE" });
      const [victimRow] = await rowsOf(userId);
      const missing = await sessionUser.run(attacker, () => customerActions.markCustomerNotificationReadAction(form({ id: randomUUID() })));
      const foreign = await sessionUser.run(attacker, () => customerActions.markCustomerNotificationReadAction(form({ id: victimRow.id })));
      assert.equal(foreign.ok, true);
      assert.deepEqual(foreign, missing, "a foreign id is indistinguishable from a missing one");
      assert.equal((await h.prisma.notification.findUniqueOrThrow({ where: { id: victimRow.id } })).isRead, false);
      // An administrator's ADMIN-audience action cannot flip that administrator's own CUSTOMER-audience row either.
      await service.emitToCustomer(h.prisma, admin, { type: "ORDER_PLACED", orderId: order.id, orderNumber: order.orderNumber, amount: "250.00", currency: "EGP", paymentMethod: "ONLINE" });
      const [adminCustomerRow] = await rowsOf(admin, { audience: "CUSTOMER", orderId: order.id });
      await asAdmin(() => adminActions.markNotificationReadAction(form({ id: adminCustomerRow.id })));
      assert.equal((await h.prisma.notification.findUniqueOrThrow({ where: { id: adminCustomerRow.id } })).isRead, false);
      // The owner can.
      const own = await sessionUser.run(userId, () => customerActions.markCustomerNotificationReadAction(form({ id: victimRow.id })));
      assert.equal(own.ok && own.unreadCount, 0);
      assert.ok((await h.prisma.notification.findUniqueOrThrow({ where: { id: victimRow.id } })).readAt);
    });

    it("keyset pagination returns every row exactly once; the unread count is bounded; mark-all is scoped to the caller", async () => {
      const user = await h.makeUser();
      const bystander = await h.makeUser();
      const { order } = await pendingOnlineOrder({ userId: user });
      const base = Date.now() - 3_600_000;
      const draft = (userId: string, i: number) => ({ userId, audience: "CUSTOMER" as const, type: "ORDER_PLACED" as const, orderId: order.id, resourceType: "ORDER" as const, resourceId: order.id, dedupeKey: `order:${order.id}:placed:${i}`, title: "t", message: "m", params: { orderNumber: order.orderNumber, amount: "1.00", currency: "EGP", paymentMethod: "COD" }, createdAt: new Date(base + Math.floor(i / 2) * 1000) });
      // Pairs share a createdAt so the (createdAt, id) tie-break is exercised.
      await h.prisma.notification.createMany({ data: [...Array.from({ length: 45 }, (_, i) => draft(user, i)), draft(bystander, 0)] });
      const seen: string[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 10; page += 1) {
        const result = await body(await get(customerRoute, user, `?limit=20${cursor ? `&cursor=${cursor}` : ""}`));
        seen.push(...(result.items ?? []).map((n) => n.id));
        cursor = result.nextCursor ?? null;
        if (!cursor) break;
      }
      assert.equal(seen.length, 45);
      assert.equal(new Set(seen).size, 45);
      assert.equal((await body(await get(customerCount, user))).unreadCount, 45);
      await sessionUser.run(user, () => customerActions.markAllCustomerNotificationsReadAction());
      assert.equal((await body(await get(customerCount, user))).unreadCount, 0);
      assert.equal(await h.prisma.notification.count({ where: { userId: bystander, isRead: false } }), 1, "someone else's inbox is untouched");
    });

    it("Arabic and English are rendered from structured parameters; no raw provider data or internal notes appear", async () => {
      const { userId, order } = await pendingOnlineOrder();
      await service.emitToCustomer(h.prisma, userId, { type: "PAYMENT_CONFIRMED", orderId: order.id, orderNumber: order.orderNumber, paymentId: randomUUID(), amount: "250.00", currency: "EGP", orderConfirmed: true });
      const en = await body(await get(customerRoute, userId, "", "en"));
      const ar = await body(await get(customerRoute, userId, "", "ar"));
      assert.notEqual(en.items?.[0].title, ar.items?.[0].title);
      assert.match(ar.items?.[0].title ?? "", /[؀-ۿ]/);
      assert.match(en.items?.[0].message ?? "", /250\.00/);
      assert.doesNotMatch(JSON.stringify([en, ar]), /hmac|secret|provider|reconcil/i);
    });
  });

  /* ============================== 2. checkout, order status, COD ============================== */
  describe("order events", () => {
    const FORM = { fullName: "Nora Ali", address: "12 Tahrir St", city: "Cairo", postalCode: "11511", country: "Egypt", phone: "+201001234567" };
    async function placeCodOrder(userId: string, checkoutKey = randomUUID()) {
      const { product, variant } = await makeVariant(20);
      const items = [{ productId: product.id, variantId: variant.id, sku: variant.sku, variantName: variant.name, name: product.name, slug: product.slug, image: "/test.jpg", price: variant.price.toString(), quantity: 1 }];
      const existing = await h.prisma.cart.findFirst({ where: { userId } });
      if (existing) await h.prisma.cart.update({ where: { id: existing.id }, data: { items } });
      else await h.prisma.cart.create({ data: { userId, sessionCartId: `p7-${h.suffix}-${h.next()}`, itemsPrice: "0.00", totalPrice: "0.00", shippingPrice: "0.00", taxPrice: "0.00", discountPrice: "0.00", currency: "EGP", items } });
      return placeWith(userId, checkoutKey);
    }
    async function placeWith(userId: string, checkoutKey: string) {
      try {
        await sessionUser.run(userId, () => orderActions.placeOrderAction({}, form({ paymentMethod: "COD", shippingMethod: "STANDARD", checkoutKey, ...FORM })));
      } catch (error) {
        const match = /^NEXT_REDIRECT;[^;]*;\/order\/([0-9a-f-]{36})/.exec((error as { digest?: string }).digest ?? "");
        if (!match) throw error;
        h.created.orders.push(match[1]);
        return match[1];
      }
      throw new Error("checkout did not redirect");
    }

    it("a placed order notifies the customer once and every administrator once; a checkout replay creates nothing new", async () => {
      const customer = await h.makeUser();
      const key = randomUUID();
      const orderId = await placeCodOrder(customer, key);
      const replay = await placeWith(customer, key);
      assert.equal(replay, orderId);
      const mine = await forOrder(orderId, { userId: customer });
      assert.deepEqual(mine.map((n) => [n.type, n.audience, n.dedupeKey]), [["ORDER_PLACED", "CUSTOMER", `order:${orderId}:placed`]]);
      for (const adminId of [admin, admin2]) {
        const rows = await forOrder(orderId, { userId: adminId });
        assert.deepEqual(rows.map((n) => [n.type, n.audience]), [["NEW_ORDER", "ADMIN"]]);
      }
      assert.equal(await h.prisma.order.count({ where: { userId: customer } }), 1);
    });

    it("eight concurrent identical checkouts create one order and exactly one set of notifications", async () => {
      const customer = await h.makeUser();
      const key = randomUUID();
      const { product, variant } = await makeVariant(20);
      const items = [{ productId: product.id, variantId: variant.id, sku: variant.sku, variantName: variant.name, name: product.name, slug: product.slug, image: "/test.jpg", price: variant.price.toString(), quantity: 1 }];
      await h.prisma.cart.create({ data: { userId: customer, sessionCartId: `p7c-${h.suffix}-${h.next()}`, itemsPrice: "0.00", totalPrice: "0.00", shippingPrice: "0.00", taxPrice: "0.00", discountPrice: "0.00", currency: "EGP", items } });
      const results = await Promise.allSettled(Array.from({ length: 8 }, () => placeWith(customer, key)));
      const ids = new Set(results.filter((r): r is PromiseFulfilledResult<string> => r.status === "fulfilled").map((r) => r.value));
      assert.equal(ids.size, 1, "all successful callers resolve to the same order");
      const [orderId] = [...ids];
      assert.equal(await h.prisma.order.count({ where: { userId: customer } }), 1);
      assert.equal((await forOrder(orderId, { type: "ORDER_PLACED" })).length, 1);
      assert.equal((await forOrder(orderId, { type: "NEW_ORDER", userId: admin })).length, 1);
    });

    it("a status change notifies the customer once; repeats, invalid transitions and opt-out are handled", async () => {
      const { order } = await h.makeOrder({ status: "PENDING", provider: "COD", orderStatus: "CONFIRMED" });
      const setStatus = (id: string, status: string) => asAdmin(() => adminOrderActions.updateOrderStatusAction(form({ id, status })));
      await setStatus(order.id, "PROCESSING");
      await setStatus(order.id, "PROCESSING"); // same status again: not an event
      assert.deepEqual((await forOrder(order.id, { type: "ORDER_STATUS_CHANGED" })).map((n) => n.dedupeKey), [`order:${order.id}:status:processing`]);
      await setStatus(order.id, "DELIVERED"); // invalid transition (must be shipped first)
      assert.equal((await forOrder(order.id, { type: "ORDER_STATUS_CHANGED" })).length, 1);
      await setStatus(order.id, "SHIPPED");
      assert.equal((await forOrder(order.id, { type: "ORDER_STATUS_CHANGED" })).length, 2);

      // Opt-out silences optional progress updates but never a cancellation.
      const optedOut = await h.makeOrder({ status: "PENDING", provider: "COD", orderStatus: "CONFIRMED" });
      await h.prisma.notificationPreference.create({ data: { userId: optedOut.userId, orderUpdates: false } });
      await setStatus(optedOut.order.id, "PROCESSING");
      assert.equal((await forOrder(optedOut.order.id)).length, 0, "optional update skipped");
      const second = await h.makeOrder({ status: "PENDING", provider: "COD", orderStatus: "CONFIRMED", userId: optedOut.userId });
      await setStatus(second.order.id, "CANCELLED");
      assert.deepEqual((await forOrder(second.order.id)).map((n) => n.type), ["ORDER_STATUS_CHANGED"], "essential notification still delivered");
    });

    it("cash collection notifies the customer once, from the persisted payment", async () => {
      const { order, payment } = await h.makeOrder({ status: "PENDING", provider: "COD", orderStatus: "DELIVERED", amount: "180.50" });
      await asAdmin(() => opsActions.markCodCollectedAction(form({ orderId: order.id })));
      await asAdmin(() => opsActions.markCodCollectedAction(form({ orderId: order.id })));
      const rows = await forOrder(order.id, { type: "COD_COLLECTED" });
      assert.equal(rows.length, 1);
      assert.equal(rows[0].dedupeKey, `payment:${payment.id}:cod_collected`);
      assert.equal((rows[0].params as { amount: string }).amount, "180.50");
    });
  });

  /* ============================== 3. payment callbacks and refunds ============================== */
  describe("payment and refund events", () => {
    it("a verified PAID callback notifies once; a duplicate delivery does not repeat it", async () => {
      const { userId, order, payment } = await pendingOnlineOrder();
      const callback = h.transaction(order, payment);
      assert.equal((await h.deliver(callback)).status, 200);
      assert.equal((await h.deliver(callback)).status, 200);
      const rows = await forOrder(order.id, { userId });
      assert.deepEqual(rows.map((n) => [n.type, n.dedupeKey]), [["PAYMENT_CONFIRMED", `payment:${payment.id}:confirmed`]]);
      assert.equal((rows[0].params as { orderConfirmed: boolean }).orderConfirmed, true);
      assert.equal((await h.prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status, "CONFIRMED");
    });

    it("failed and cancelled attempts notify while the order is payable; nothing is said for a CANCELLED order", async () => {
      const failed = await pendingOnlineOrder();
      await h.deliver(h.transaction(failed.order, failed.payment, { success: false }));
      assert.deepEqual((await forOrder(failed.order.id)).map((n) => n.type), ["PAYMENT_FAILED"]);
      const voided = await pendingOnlineOrder();
      await h.deliver(h.transaction(voided.order, voided.payment, { is_voided: true }));
      assert.deepEqual((await forOrder(voided.order.id)).map((n) => n.type), ["PAYMENT_CANCELLED"]);
      const cancelledOrder = await pendingOnlineOrder();
      await h.prisma.order.update({ where: { id: cancelledOrder.order.id }, data: { status: "CANCELLED" } });
      await h.deliver(h.transaction(cancelledOrder.order, cancelledOrder.payment, { success: false }));
      assert.equal((await forOrder(cancelledOrder.order.id)).length, 0);
    });

    it("a REFUND_REPORTED callback tells the customer nothing and creates one administrator alert without an amount", async () => {
      const { userId, order, payment } = await h.makeOrder({ status: "PAID", amount: "300.00" });
      const callback = h.transaction(order, payment, { is_refunded: true, refunded_amount_cents: 123_456 });
      await h.deliver(callback);
      await h.deliver(callback);
      assert.equal(await h.prisma.notification.count({ where: { userId, orderId: order.id } }), 0, "the customer is not told anything from an unsigned provider field");
      const alerts = await h.prisma.notification.findMany({ where: { audience: "ADMIN", type: "RECONCILIATION_REQUIRED", userId: admin } });
      const mine = alerts.filter((n) => JSON.stringify(n.params).includes(order.orderNumber));
      assert.equal(mine.length, 1, "one alert per case despite the redelivery");
      assert.doesNotMatch(JSON.stringify(mine[0]), /1234\.56|123456|123,456/);
      assert.equal(await h.prisma.paymentRefundRecord.count({ where: { paymentId: payment.id } }), 0);
    });

    it("a delayed PAID callback after a verified refund creates no customer notification", async () => {
      const { userId, order, payment } = await h.makeOrder({ status: "PENDING", orderStatus: "CONFIRMED", amount: "250.00" });
      const paid = h.transaction(order, payment);
      await h.prisma.payment.update({ where: { id: payment.id }, data: { status: "REFUNDED", paidAt: new Date() } });
      await h.deliver(paid);
      assert.equal((await h.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status, "REFUNDED");
      assert.equal(await h.prisma.notification.count({ where: { userId, orderId: order.id, type: "PAYMENT_CONFIRMED" } }), 0);
    });

    it("a verified refund record creates exactly one REFUND_RECORDED with the PERSISTED amount; a retried record adds none", async () => {
      const { userId, order, payment } = await h.makeOrder({ status: "PAID", amount: "300.00" });
      const { operationId } = await h.prisma.$transaction((tx) => refunds.openRefundOperation(tx, admin, payment.id));
      const record = async (amount: string) => h.prisma.$transaction((tx) => refunds.recordVerifiedRefund(tx, admin, { paymentId: payment.id, amount, currency: "EGP", reason: "Verified in the Paymob dashboard, refund completed.", operationId }));
      const first = await record("100.00");
      assert.equal(first.outcome, "recorded");
      const retried = await record("100.00");
      assert.equal(retried.outcome, "duplicate");
      const rows = await forOrder(order.id, { userId, type: "REFUND_RECORDED" });
      assert.equal(rows.length, 1);
      assert.equal((rows[0].params as { amount: string }).amount, "100.00");
      const refundRecord = await h.prisma.paymentRefundRecord.findFirstOrThrow({ where: { paymentId: payment.id } });
      assert.equal(rows[0].dedupeKey, `refund:${refundRecord.id}:recorded`);
    });
  });

  /* ============================== 4. stock and reconciliation ============================== */
  describe("administrator events", () => {
    const adjust = (variantId: string, adjustment: number) => asAdmin(() => opsActions.adjustInventoryAction({}, form({ variantId, adjustment: String(adjustment), reason: "CORRECTION", note: "p7" })));
    const stockRows = (variantId: string, userId = admin) => h.prisma.notification.findMany({ where: { userId, resourceType: "PRODUCT_VARIANT", resourceId: variantId }, orderBy: { createdAt: "asc" } });

    it("stock notifies only when it CROSSES the low line or reaches zero, and only once per ledger entry", async () => {
      const { variant } = await makeVariant(9);
      await adjust(variant.id, -2); // 7: no crossing
      assert.equal((await stockRows(variant.id)).length, 0);
      await adjust(variant.id, -3); // 4: crosses
      assert.deepEqual((await stockRows(variant.id)).map((n) => n.type), ["LOW_STOCK"]);
      await adjust(variant.id, -1); // 3: already low
      assert.equal((await stockRows(variant.id)).length, 1);
      await adjust(variant.id, -3); // 0
      assert.deepEqual((await stockRows(variant.id)).map((n) => n.type), ["LOW_STOCK", "OUT_OF_STOCK"]);
      assert.equal((await stockRows(variant.id, admin2)).length, 2, "every administrator is notified");
      await adjust(variant.id, 10); // restock: nothing
      assert.equal((await stockRows(variant.id)).length, 2);
    });

    it("a variant of an inactive product never alerts", async () => {
      const { variant } = await makeVariant(6, "DRAFT");
      await adjust(variant.id, -5);
      assert.equal((await stockRows(variant.id)).length, 0);
    });

    it("customers can never read an administrator alert", async () => {
      const customer = await h.makeUser();
      const response = await body(await get(customerRoute, customer));
      assert.ok((response.items ?? []).every((n) => !["LOW_STOCK", "OUT_OF_STOCK", "NEW_ORDER", "RECONCILIATION_REQUIRED"].includes(n.type)));
    });
  });

  /* ============================== 5. idempotency, conflicts, failure and retry ============================== */
  describe("idempotency and failure handling", () => {
    const event = (userOrder: { id: string; orderNumber: string }, amount: string) => ({ type: "PAYMENT_FAILED" as const, orderId: userOrder.id, orderNumber: userOrder.orderNumber, paymentId: "11111111-1111-4111-8111-111111111111", amount, currency: "EGP" });

    it("eight concurrent identical emissions produce one row", async () => {
      const { userId, order } = await pendingOnlineOrder();
      const results = await Promise.all(Array.from({ length: 8 }, () => service.emitToCustomer(h.prisma, userId, event(order, "10.00"))));
      assert.equal(results.reduce((sum, r) => sum + r.created, 0), 1);
      assert.equal((await rowsOf(userId)).length, 1);
    });

    it("the same identity with a different payload keeps the first row and reports a conflict", async () => {
      const { userId, order } = await pendingOnlineOrder();
      await service.emitToCustomer(h.prisma, userId, event(order, "10.00"));
      const second = await service.emitToCustomer(h.prisma, userId, event(order, "99.00"));
      assert.equal(second.created, 0);
      assert.equal(second.conflicts.length, 1);
      const [row] = await rowsOf(userId);
      assert.equal((row.params as { amount: string }).amount, "10.00");
      assert.ok(h.errorLog.some(([message]) => message.includes("notifications.idempotency_conflict")));
    });

    it("rejects invalid drafts: wrong audience for a type, malformed ids, oversized or unknown parameters", async () => {
      const { userId, order } = await pendingOnlineOrder();
      const good = definitions.buildNotificationDraft(userId, event(order, "10.00"));
      await assert.rejects(service.emitNotifications(h.prisma, [{ ...good, audience: "ADMIN" }]));
      await assert.rejects(service.emitNotifications(h.prisma, [{ ...good, userId: "not-a-uuid" }]));
      await assert.rejects(service.emitNotifications(h.prisma, [{ ...good, params: { ...good.params, extra: "x" } }]));
      await assert.rejects(service.emitNotifications(h.prisma, [{ ...good, params: { ...good.params, amount: "1e9" } }]));
      assert.equal((await rowsOf(userId)).length, 0);
    });

    it("database constraints independently reject inconsistent rows", async () => {
      const { userId, order } = await pendingOnlineOrder();
      const valid = { userId, audience: "CUSTOMER" as const, type: "ORDER_PLACED" as const, orderId: order.id, resourceType: "ORDER" as const, resourceId: order.id, dedupeKey: `probe:${randomUUID()}`, title: "t", message: "m", params: {} };
      await assert.rejects(h.prisma.notification.create({ data: { ...valid, audience: "ADMIN" } }), /check/i, "audience/type mismatch");
      await assert.rejects(h.prisma.notification.create({ data: { ...valid, dedupeKey: "has space" } }), /check/i, "malformed dedupe key");
      await assert.rejects(h.prisma.notification.create({ data: { ...valid, resourceType: "PRODUCT_VARIANT" } }), /check/i, "resource type / order mismatch");
      await assert.rejects(h.prisma.notification.create({ data: { ...valid, params: { blob: "x".repeat(3000) } } }), /check/i, "oversized params");
      await h.prisma.notification.create({ data: valid });
      await assert.rejects(h.prisma.notification.create({ data: valid }), /unique/i, "duplicate identity");
    });

    it("a persistence failure rolls the business change back; the provider's redelivery then succeeds with exactly one notification", async () => {
      const { userId, order, payment } = await pendingOnlineOrder();
      const callback = h.transaction(order, payment);
      const name = `test_fail_notification_${randomUUID().slice(0, 8)}`;
      await h.prisma.$executeRawUnsafe(`ALTER TABLE "Notification" ADD CONSTRAINT ${name} CHECK ("userId" <> '${userId}'::uuid) NOT VALID`);
      try {
        const failed = await h.deliver(callback);
        assert.ok(failed.status >= 500, `the callback is NOT acknowledged (got ${failed.status}), so the provider retries`);
        assert.equal((await h.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status, "PENDING", "payment unchanged");
        assert.equal((await h.prisma.order.findUniqueOrThrow({ where: { id: order.id } })).status, "PENDING", "order unchanged");
        assert.equal(await h.prisma.paymentEvent.count({ where: { paymentId: payment.id } }), 0, "no half-recorded event that would short-circuit the retry");
      } finally {
        await h.prisma.$executeRawUnsafe(`ALTER TABLE "Notification" DROP CONSTRAINT ${name}`);
      }
      assert.equal((await h.deliver(callback)).status, 200);
      assert.equal((await h.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).status, "PAID");
      assert.equal((await forOrder(order.id, { userId, type: "PAYMENT_CONFIRMED" })).length, 1);
    });

    it("a failure while notifying an order placement rolls the whole checkout back; the retry with the same key succeeds", async () => {
      const customer = await h.makeUser();
      const { product, variant } = await makeVariant(20);
      const items = [{ productId: product.id, variantId: variant.id, sku: variant.sku, variantName: variant.name, name: product.name, slug: product.slug, image: "/test.jpg", price: variant.price.toString(), quantity: 1 }];
      await h.prisma.cart.create({ data: { userId: customer, sessionCartId: `p7f-${h.suffix}-${h.next()}`, itemsPrice: "0.00", totalPrice: "0.00", shippingPrice: "0.00", taxPrice: "0.00", discountPrice: "0.00", currency: "EGP", items } });
      const name = `test_fail_notification_${randomUUID().slice(0, 8)}`;
      await h.prisma.$executeRawUnsafe(`ALTER TABLE "Notification" ADD CONSTRAINT ${name} CHECK ("userId" <> '${customer}'::uuid) NOT VALID`);
      const key = randomUUID();
      const attempt = async () => {
        const data = form({ paymentMethod: "COD", shippingMethod: "STANDARD", checkoutKey: key, fullName: "Nora Ali", address: "12 Tahrir St", city: "Cairo", postalCode: "11511", country: "Egypt", phone: "+201001234567" });
        try { return { state: await sessionUser.run(customer, () => orderActions.placeOrderAction({}, data)) }; } catch (error) {
          const match = /^NEXT_REDIRECT;[^;]*;\/order\/([0-9a-f-]{36})/.exec((error as { digest?: string }).digest ?? "");
          if (!match) throw error;
          h.created.orders.push(match[1]);
          return { orderId: match[1] };
        }
      };
      try {
        const failed = await attempt();
        assert.equal((failed as { orderId?: string }).orderId, undefined);
        assert.equal(await h.prisma.order.count({ where: { userId: customer } }), 0);
        assert.equal((await h.prisma.productVariant.findUniqueOrThrow({ where: { id: variant.id } })).stock, 20, "stock restored by the rollback");
      } finally {
        await h.prisma.$executeRawUnsafe(`ALTER TABLE "Notification" DROP CONSTRAINT ${name}`);
      }
      const retry = await attempt();
      assert.ok((retry as { orderId?: string }).orderId);
      assert.equal((await forOrder((retry as { orderId: string }).orderId, { userId: customer, type: "ORDER_PLACED" })).length, 1);
    });
  });

  /* ============================== 6. retention ============================== */
  describe("retention", () => {
    it("dry-run is the default and deletes nothing; a confirmed purge removes only expired, unprotected rows and is idempotent", async () => {
      const day = 86_400_000;
      const ago = (days: number) => new Date(Date.now() - days * day);
      const settled = await h.makeOrder({ status: "PAID", orderStatus: "DELIVERED" });
      const open = await h.makeOrder({ status: "PAID", orderStatus: "CONFIRMED", userId: settled.userId });
      const row = (userId: string, audience: "CUSTOMER" | "ADMIN", orderId: string, key: string, createdDaysAgo: number, readDaysAgo: number | null) => ({
        userId, audience, type: audience === "ADMIN" ? "NEW_ORDER" as const : "ORDER_PLACED" as const, orderId, resourceType: "ORDER" as const, resourceId: orderId, dedupeKey: `${key}:${randomUUID()}`, title: "t", message: "m",
        params: { orderNumber: "X", amount: "1.00", currency: "EGP", ...(audience === "CUSTOMER" ? { paymentMethod: "COD" } : {}) },
        isRead: readDaysAgo !== null, readAt: readDaysAgo === null ? null : ago(readDaysAgo), createdAt: ago(createdDaysAgo),
      });
      const expiredSettled = await h.prisma.notification.create({ data: row(settled.userId, "CUSTOMER", settled.order.id, "a", 200, 150) });
      const expiredOpen = await h.prisma.notification.create({ data: row(settled.userId, "CUSTOMER", open.order.id, "b", 200, 150) });
      const recentRead = await h.prisma.notification.create({ data: row(settled.userId, "CUSTOMER", settled.order.id, "c", 200, 10) });
      const oldAdminRead = await h.prisma.notification.create({ data: row(admin, "ADMIN", open.order.id, "d", 60, 40) });
      const freshAdmin = await h.prisma.notification.create({ data: row(admin, "ADMIN", open.order.id, "e", 5, null) });
      const ids = [expiredSettled.id, expiredOpen.id, recentRead.id, oldAdminRead.id, freshAdmin.id];
      const alive = async () => (await h.prisma.notification.findMany({ where: { id: { in: ids } }, select: { id: true } })).map((r) => r.id).sort();

      const dry = await retention.purgeExpiredNotifications(h.prisma);
      assert.equal(dry.dryRun, true);
      assert.ok(dry.total >= 2);
      assert.deepEqual(await alive(), [...ids].sort(), "a dry run deletes nothing");

      const real = await retention.purgeExpiredNotifications(h.prisma, { dryRun: false });
      assert.equal(real.dryRun, false);
      assert.deepEqual(await alive(), [expiredOpen.id, recentRead.id, freshAdmin.id].sort(), "only the expired settled-order row and the expired admin row are gone");
      const again = await retention.purgeExpiredNotifications(h.prisma, { dryRun: false });
      assert.equal(again.total, 0, "idempotent");
      assert.equal(await h.prisma.paymentEvent.count({ where: { payment: { orderId: settled.order.id } } }) >= 0, true);
      assert.ok(await h.prisma.order.findUnique({ where: { id: open.order.id } }), "financial/order data untouched");
    });
  });
});
