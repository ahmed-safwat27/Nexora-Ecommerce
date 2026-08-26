import "dotenv/config";
import bcrypt from "bcryptjs";

import { PrismaPg } from "@prisma/adapter-pg";
import {
  Prisma,
  PrismaClient,
} from "../lib/generated/prisma/client";
import { ensureDevelopmentAdmin, getDevSeedPassword } from "../lib/dev-admin-seed";

export { getDevSeedPassword };

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error("DATABASE_URL is not defined.");
}

if (
  process.env.NODE_ENV === "production" &&
  process.env.ALLOW_PRODUCTION_SEED !== "true"
) {
  throw new Error(
    "Production seeding is disabled. Set ALLOW_PRODUCTION_SEED=true only for an intentional demo deployment.",
  );
}

const adapter = new PrismaPg({
  connectionString,
});

const prisma = new PrismaClient({
  adapter,
});

const sampleCategories = [
  { name: "Clothing", slug: "clothing", description: "Expressive essentials designed for daily movement." },
  { name: "Accessories", slug: "accessories", description: "Useful details with a distinct Nexora point of view." },
  { name: "Cups", slug: "cups", description: "Designed drinkware for everyday rituals." },
  { name: "Bags", slug: "bags", description: "Carry pieces built around form and function." },
] as const;

const sampleProducts = [
  { name: "Nexora Essential Hoodie", slug: "nexora-essential-hoodie", categorySlug: "clothing", brand: "Nexora", description: "A structured heavyweight hoodie designed as an expressive everyday layer.", shortDescription: "Heavyweight everyday hoodie with a confident structured fit.", image: "/images/products/nike-air-max-270.jpg", price: "1890.00", featured: true, variants: [
    { sku: "NX-HOOD-BLK-S", name: "Black / S", size: "S", color: "Black", price: "1890.00", compareAtPrice: "2200.00", stock: 8, isDefault: true },
    { sku: "NX-HOOD-BLK-M", name: "Black / M", size: "M", color: "Black", price: "1890.00", compareAtPrice: "2200.00", stock: 12, isDefault: false },
    { sku: "NX-HOOD-IVO-M", name: "Ivory / M", size: "M", color: "Ivory", price: "1890.00", compareAtPrice: "2200.00", stock: 5, isDefault: false },
    { sku: "NX-HOOD-IVO-L", name: "Ivory / L", size: "L", color: "Ivory", price: "1890.00", compareAtPrice: "2200.00", stock: 0, isDefault: false },
  ] },
  { name: "Nexora Form Mug", slug: "nexora-form-mug", categorySlug: "cups", brand: "Nexora", description: "A simple ceramic mug sharpened by bold proportion and a tactile finish.", shortDescription: "A tactile ceramic object for the first ritual of the day.", image: "/images/products/adidas-ultraboost.jpg", price: "420.00", featured: true, variants: [
    { sku: "NX-MUG-CHAR", name: "Default", color: "Charcoal", price: "420.00", compareAtPrice: null, stock: 20, isDefault: true },
  ] },
  { name: "Nexora Transit Tote", slug: "nexora-transit-tote", categorySlug: "bags", brand: "Nexora", description: "A durable city tote with considered compartments and minimal external branding.", shortDescription: "A durable city tote made for expressive utility.", image: "/images/products/nike-air-max-270.jpg", price: "950.00", featured: false, variants: [
    { sku: "NX-TOTE-ORG", name: "Signal Orange", color: "Orange", price: "950.00", compareAtPrice: null, stock: 3, isDefault: true },
    { sku: "NX-TOTE-BLK", name: "Black", color: "Black", price: "950.00", compareAtPrice: null, stock: 11, isDefault: false },
  ] },
] as const;

/**
 * DEVELOPMENT / TEST credentials only. The password must be supplied via
 * environment variables so we never ship a real or default password into
 * source control.
 */
const DEV_TEST_PASSWORD = getDevSeedPassword();

async function main() {
  console.log("Seeding database...");

  for (const category of sampleCategories) {
    await prisma.category.upsert({ where: { slug: category.slug }, update: { ...category, status: "ACTIVE" }, create: { ...category, status: "ACTIVE" } });
  }

  for (const product of sampleProducts) {
    const data = {
      name: product.name, slug: product.slug, brand: product.brand, description: product.description,
      shortDescription: product.shortDescription, price: new Prisma.Decimal(product.price), status: "ACTIVE" as const,
      isFeatured: product.featured, category: { connect: { slug: product.categorySlug } },
    };
    const saved = await prisma.product.upsert({ where: { slug: product.slug }, update: data, create: data });
    await prisma.$transaction(async (tx) => {
      await tx.productImage.deleteMany({ where: { productId: saved.id } });
      await tx.productImage.create({ data: { productId: saved.id, url: product.image, altText: product.name, position: 0 } });
      for (const variant of product.variants) {
        const variantData = { productId: saved.id, ...variant, price: new Prisma.Decimal(variant.price), compareAtPrice: variant.compareAtPrice ? new Prisma.Decimal(variant.compareAtPrice) : null, status: "ACTIVE" as const };
        const { stock: initialStock, ...variantMetadata } = variantData;
        await tx.productVariant.upsert({ where: { sku: variant.sku }, update: variantMetadata, create: { ...variantMetadata, stock: initialStock } });
      }
      await tx.productVariant.updateMany({ where: { productId: saved.id, sku: { notIn: product.variants.map((variant) => variant.sku) } }, data: { status: "ARCHIVED", isDefault: false } });
    });
  }

  await prisma.coupon.upsert({
    where: { code: "WELCOME10" },
    update: { type: "PERCENTAGE", value: new Prisma.Decimal("10.00"), minimumSubtotal: new Prisma.Decimal("500.00"), isActive: true, usageLimit: 100 },
    create: { code: "WELCOME10", type: "PERCENTAGE", value: new Prisma.Decimal("10.00"), minimumSubtotal: new Prisma.Decimal("500.00"), isActive: true, usageLimit: 100 },
  });

  const sampleUsers: Prisma.UserCreateInput[] = [
    {
      name: "John Doe",
      email: "john@example.com",
      password: await bcrypt.hash(DEV_TEST_PASSWORD, 12),
      role: "USER",
      image: null,
      emailVerified: new Date(),
    },
  ];

  // Users are upserted on `email` rather than deleted and recreated. This
  // preserves each user's `id` (and anything referencing it — accounts,
  // sessions, future orders) across repeated seed runs, and never deletes
  // users created outside this script (e.g. through sign-up).
  for (const user of sampleUsers) {
    await prisma.user.upsert({
      where: { email: user.email },
      update: {
        name: user.name,
        password: user.password,
        role: user.role,
        image: user.image,
        emailVerified: user.emailVerified,
      },
      create: user,
    });
  }

  const adminSeed = await ensureDevelopmentAdmin(prisma, DEV_TEST_PASSWORD);

  console.log(
    `Seeded/updated ${sampleProducts.length} products and ${sampleUsers.length + 1} users successfully!`,
  );
  console.log("\n[DEVELOPMENT/TEST credentials — do not use in production]");
  console.log(`  ADMIN ${adminSeed.email} / ${DEV_TEST_PASSWORD}`);
  console.log(`  USER  john@example.com / ${DEV_TEST_PASSWORD}`);
}

const isDirectExecution = process.argv[1]?.replaceAll("\\", "/").endsWith("/db/seed.ts");

if (isDirectExecution) {
  main()
    .catch((error) => {
      console.error("Seeding failed:", error);
      process.exitCode = 1;
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
