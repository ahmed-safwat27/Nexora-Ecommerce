import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { it } from "node:test";

const databaseUrl = process.env.TEST_DATABASE_URL;

/**
 * Exercises the parts of Phase 7 that only a real database can verify:
 * the (userId, dedupeKey) uniqueness guard (Phase 7 generalised the original (userId, orderId, type) guard; the intent is unchanged: one row per admin per order), multi-admin fan-out with
 * independent read state, and ownership isolation between two Admins.
 * Skipped (not failed) when TEST_DATABASE_URL is unset, matching
 * tests/integration/commerce-db.test.ts.
 */
it(
  "creates one notification per admin, enforces the duplicate guard, and isolates ownership",
  { skip: databaseUrl ? false : "TEST_DATABASE_URL is not set (PostgreSQL integration test)" },
  async () => {
    const [{ Pool }, { PrismaPg }, { PrismaClient }] = await Promise.all([
      import("pg"),
      import("@prisma/adapter-pg"),
      import("../../lib/generated/prisma/client"),
    ]);
    const pool = new Pool({ connectionString: databaseUrl, max: 4 });
    const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
    const suffix = randomUUID().slice(0, 8);
    let customerId = "";
    let adminAId = "";
    let adminBId = "";
    let categoryId = "";
    let productId = "";
    let variantId = "";
    let orderId = "";

    try {
      const customer = await prisma.user.create({ data: { email: `phase7-customer-${suffix}@example.com`, name: "Phase 7 Customer", role: "USER" } });
      customerId = customer.id;
      const adminA = await prisma.user.create({ data: { email: `phase7-admin-a-${suffix}@example.com`, name: "Admin A", role: "ADMIN" } });
      adminAId = adminA.id;
      const adminB = await prisma.user.create({ data: { email: `phase7-admin-b-${suffix}@example.com`, name: "Admin B", role: "ADMIN" } });
      adminBId = adminB.id;

      const category = await prisma.category.create({ data: { name: `Phase7 ${suffix}`, slug: `phase7-${suffix}`, status: "ACTIVE" } });
      categoryId = category.id;
      const product = await prisma.product.create({ data: { name: `Phase7 product ${suffix}`, slug: `phase7-product-${suffix}`, description: "d", shortDescription: "d", brand: "Nexora", price: "50.00", status: "ACTIVE", categoryId } });
      productId = product.id;
      const variant = await prisma.productVariant.create({ data: { productId, sku: `PHASE7-${suffix}`, name: "Default", price: "50.00", stock: 5, status: "ACTIVE", isDefault: true } });
      variantId = variant.id;

      const order = await prisma.order.create({
        data: {
          orderNumber: `NX-${suffix}`, checkoutKey: randomUUID(), userId: customerId,
          shippingAddress: { fullName: "Phase Seven", address: "1 Test St", city: "Cairo", postalCode: "11511", country: "Egypt" },
          paymentMethod: "COD", shippingMethod: "STANDARD", currency: "EGP",
          subtotal: "50.00", discountPrice: "0.00", shippingPrice: "0.00", taxPrice: "0.00", totalPrice: "50.00", status: "CONFIRMED",
          items: { create: { productId, categoryId, categoryName: category.name, variantId, sku: variant.sku, productName: product.name, variantName: variant.name, slug: product.slug, image: "/test.jpg", unitPrice: "50.00", quantity: 1, lineTotal: "50.00" } },
        },
      });
      orderId = order.id;

      // Multi-admin fan-out: every current ADMIN gets their own row for this order.
      const admins = await prisma.user.findMany({ where: { role: "ADMIN", id: { in: [adminAId, adminBId] } }, select: { id: true } });
      await prisma.notification.createMany({
        data: admins.map((admin) => ({ userId: admin.id, orderId, type: "NEW_ORDER", audience: "ADMIN", resourceType: "ORDER", resourceId: orderId, dedupeKey: `order:${orderId}:new`, title: "New order received", message: `Order ${order.orderNumber}` })),
        skipDuplicates: true,
      });
      const allForOrder: Array<{ isRead: boolean }> = await prisma.notification.findMany({ where: { orderId } });
      assert.equal(allForOrder.length, 2);
      assert.deepEqual(allForOrder.map((n) => n.isRead).sort(), [false, false]);

      // Duplicate prevention: retried checkout / retried transaction / repeated
      // polling can never create a second (userId, dedupeKey) row.
      await prisma.notification.createMany({
        data: admins.map((admin) => ({ userId: admin.id, orderId, type: "NEW_ORDER", audience: "ADMIN", resourceType: "ORDER", resourceId: orderId, dedupeKey: `order:${orderId}:new`, title: "New order received", message: `Order ${order.orderNumber}` })),
        skipDuplicates: true,
      });
      assert.equal(await prisma.notification.count({ where: { orderId } }), 2);
      await assert.rejects(prisma.notification.create({ data: { userId: adminAId, orderId, type: "NEW_ORDER", audience: "ADMIN", resourceType: "ORDER", resourceId: orderId, dedupeKey: `order:${orderId}:new`, title: "dup", message: "dup" } }));

      // Independent read state: Admin A marking their notification read must
      // not affect Admin B's notification for the same order.
      await prisma.notification.updateMany({ where: { orderId, userId: adminAId }, data: { isRead: true, readAt: new Date() } });
      const adminARow = await prisma.notification.findUniqueOrThrow({ where: { userId_dedupeKey: { userId: adminAId, dedupeKey: `order:${orderId}:new` } } });
      const adminBRow = await prisma.notification.findUniqueOrThrow({ where: { userId_dedupeKey: { userId: adminBId, dedupeKey: `order:${orderId}:new` } } });
      assert.equal(adminARow.isRead, true);
      assert.equal(adminBRow.isRead, false);

      // Ownership / IDOR: Admin B cannot mark Admin A's notification read by
      // including their own id in the update filter (mirrors the Server
      // Action's `updateMany({ where: { id, userId } })` pattern).
      const crossOwnerAttempt = await prisma.notification.updateMany({ where: { id: adminARow.id, userId: adminBId }, data: { isRead: false } });
      assert.equal(crossOwnerAttempt.count, 0);
      const adminARowAfter = await prisma.notification.findUniqueOrThrow({ where: { id: adminARow.id } });
      assert.equal(adminARowAfter.isRead, true, "Admin B must not be able to flip Admin A's notification");
    } finally {
      if (orderId) {
        await prisma.notification.deleteMany({ where: { orderId } });
        await prisma.order.delete({ where: { id: orderId } }).catch(() => {});
      }
      if (variantId) await prisma.productVariant.delete({ where: { id: variantId } }).catch(() => {});
      if (productId) await prisma.product.delete({ where: { id: productId } }).catch(() => {});
      if (categoryId) await prisma.category.delete({ where: { id: categoryId } }).catch(() => {});
      if (adminAId) await prisma.user.delete({ where: { id: adminAId } }).catch(() => {});
      if (adminBId) await prisma.user.delete({ where: { id: adminBId } }).catch(() => {});
      if (customerId) await prisma.user.delete({ where: { id: customerId } }).catch(() => {});
      await prisma.$disconnect();
      await pool.end();
    }
  },
);
