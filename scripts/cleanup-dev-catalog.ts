import "dotenv/config";

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../lib/generated/prisma/client";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error("DATABASE_URL is not defined.");
}

if (process.env.NODE_ENV === "production") {
  throw new Error("This cleanup is prohibited in production. Use only a local development database.");
}

if (process.env.ALLOW_DEV_CATALOG_RESET !== "true") {
  throw new Error("Set ALLOW_DEV_CATALOG_RESET=true to confirm this is a development-only cleanup.");
}

const adapter = new PrismaPg({ connectionString });
const prisma = new PrismaClient({ adapter });

const TEST_CATEGORY_SUGS = new Set([
  "clothing",
  "accessories",
  "cups",
  "bags",
]);

const ADMIN_EMAIL = "admin@example.com";

function normalizeItem(item: unknown) {
  if (!item || typeof item !== "object") {
    return null;
  }

  const record = item as Record<string, unknown>;
  return {
    productId: typeof record.productId === "string" ? record.productId : null,
    variantId: typeof record.variantId === "string" ? record.variantId : null,
  };
}

async function main() {
  const admin = await prisma.user.findUnique({
    where: { email: ADMIN_EMAIL },
    select: { id: true, email: true, role: true },
  });

  if (!admin || admin.role !== "ADMIN") {
    throw new Error("Admin account is missing or not marked as ADMIN. Refusing to continue.");
  }

  const products = await prisma.product.findMany({
    select: { id: true, slug: true, categoryId: true, category: { select: { id: true, name: true, slug: true } } },
  });

  const productIds = products.map((product) => product.id);
  const productLookup = new Set(productIds);

  const variantIds = productIds.length
    ? (
        await prisma.productVariant.findMany({
          where: { productId: { in: productIds } },
          select: { id: true },
        })
      ).map((variant) => variant.id)
    : [];

  const variantLookup = new Set(variantIds);

  const orderIdsFromItems = productIds.length
    ? (
        await prisma.orderItem.findMany({
          where: {
            OR: [
              { productId: { in: productIds } },
              { variantId: { in: variantIds } },
            ],
          },
          select: { orderId: true },
        })
      ).map((item) => item.orderId)
    : [];

  const orderIds = [...new Set(orderIdsFromItems)];

  const cartRows = await prisma.cart.findMany({
    select: { id: true, items: true },
  });

  const cartUpdates = cartRows
    .filter((cart) => Array.isArray(cart.items) && cart.items.length > 0)
    .map((cart) => {
      const filteredItems = (cart.items as unknown[])
        .map(normalizeItem)
        .filter((item): item is { productId: string; variantId: string } => !!item && !!item.productId && !!item.variantId)
        .filter((item) => !productLookup.has(item.productId) && !variantLookup.has(item.variantId));

      return {
        id: cart.id,
        items: filteredItems,
      };
    })
    .filter((cart) => cart.items.length !== ((cartRows.find((row) => row.id === cart.id)?.items as unknown[] | undefined)?.length ?? 0));

  const categoryRows = await prisma.category.findMany({
    select: { id: true, name: true, slug: true },
  });

  const categoryIdsToDelete = categoryRows
    .filter((category) => TEST_CATEGORY_SUGS.has(category.slug.toLowerCase()) || category.name.toLowerCase().includes("test") || category.name.toLowerCase().includes("seed") || category.name.toLowerCase().includes("demo"))
    .map((category) => category.id);

  console.log("Affected preview before deletion:");
  console.table([
    { table: "Product", count: products.length, reason: "Catalog products to be removed." },
    { table: "ProductImage", count: productIds.length ? await prisma.productImage.count({ where: { productId: { in: productIds } } }) : 0, reason: "Images linked to products being removed." },
    { table: "ProductVariant", count: variantIds.length, reason: "Variants linked to products being removed." },
    { table: "InventoryTransaction", count: variantIds.length ? await prisma.inventoryTransaction.count({ where: { variantId: { in: variantIds } } }) : 0, reason: "Stock adjustments for deleted product variants." },
    { table: "OrderItem", count: orderIds.length ? await prisma.orderItem.count({ where: { orderId: { in: orderIds } } }) : 0, reason: "Items on orders tied to the test catalog." },
    { table: "Payment", count: orderIds.length ? await prisma.payment.count({ where: { orderId: { in: orderIds } } }) : 0, reason: "Payment rows attached to those test orders." },
    { table: "Notification", count: orderIds.length ? await prisma.notification.count({ where: { orderId: { in: orderIds } } }) : 0, reason: "Admin order notifications tied to test orders." },
    { table: "Order", count: orderIds.length, reason: "Orders containing deleted catalog items." },
    { table: "Cart", count: cartUpdates.length, reason: "Carts containing test catalog entries in JSON items." },
    { table: "Category", count: categoryIdsToDelete.length, reason: "Seed/demo categories identified by slug or name." },
    { table: "User", count: admin ? 1 : 0, reason: "Admin account kept, not deleted." },
  ]);

  if (orderIds.length) {
    const affectedOrderIds = await prisma.order.findMany({
      where: { id: { in: orderIds } },
      select: { id: true, orderNumber: true, userId: true },
    });

    console.log("Orders affected:");
    console.table(affectedOrderIds);
  }

  if (cartUpdates.length) {
    console.log("Cart rows with test catalog items:");
    console.table(cartUpdates.map((cart) => ({ id: cart.id, itemCount: cart.items.length })));
  }

  if (productIds.length) {
    await prisma.inventoryTransaction.deleteMany({
      where: { variantId: { in: variantIds } },
    });

    await prisma.productImage.deleteMany({
      where: { productId: { in: productIds } },
    });

    await prisma.productVariant.deleteMany({
      where: { productId: { in: productIds } },
    });

    await prisma.product.deleteMany({
      where: { id: { in: productIds } },
    });
  }

  if (orderIds.length) {
    const paymentIds = (
      await prisma.payment.findMany({
        where: { orderId: { in: orderIds } },
        select: { id: true },
      })
    ).map((payment) => payment.id);

    if (paymentIds.length) {
      await prisma.paymentEvent.deleteMany({
        where: { paymentId: { in: paymentIds } },
      });
    }

    await prisma.payment.deleteMany({
      where: { orderId: { in: orderIds } },
    });

    await prisma.notification.deleteMany({
      where: { orderId: { in: orderIds } },
    });

    await prisma.orderItem.deleteMany({
      where: { orderId: { in: orderIds } },
    });

    await prisma.order.deleteMany({
      where: { id: { in: orderIds } },
    });
  }

  for (const cart of cartUpdates) {
    await prisma.cart.update({
      where: { id: cart.id },
      data: { items: cart.items as unknown as object[] },
    });
  }

  if (categoryIdsToDelete.length) {
    await prisma.category.deleteMany({
      where: { id: { in: categoryIdsToDelete } },
    });
  }

  const finalCounts = {
    products: await prisma.product.count(),
    productImages: await prisma.productImage.count(),
    productVariants: await prisma.productVariant.count(),
    inventoryTransactions: await prisma.inventoryTransaction.count(),
    orders: await prisma.order.count(),
    orderItems: await prisma.orderItem.count(),
    categories: await prisma.category.count(),
    adminUser: await prisma.user.findUnique({
      where: { email: ADMIN_EMAIL },
      select: { id: true, role: true, email: true },
    }),
  };

  console.log("Final verification:");
  console.table([
    { metric: "Product count", value: finalCounts.products },
    { metric: "ProductImage count", value: finalCounts.productImages },
    { metric: "ProductVariant count", value: finalCounts.productVariants },
    { metric: "InventoryTransaction count", value: finalCounts.inventoryTransactions },
    { metric: "Order count", value: finalCounts.orders },
    { metric: "OrderItem count", value: finalCounts.orderItems },
    { metric: "Category count", value: finalCounts.categories },
    { metric: "Admin role", value: finalCounts.adminUser?.role ?? "missing" },
  ]);
}

main()
  .catch((error) => {
    console.error("Cleanup failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
