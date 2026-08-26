import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  addItemToCartSchema,
  adminProductSchema,
  categorySchema,
  checkoutSchema,
  variantInputSchema,
  currency,
  orderIdSchema,
  profileSchema,
  signInSchema,
  signUpSchema,
  shippingAddressSchema,
  shippingLocationSchema,
  slugSchema,
} from "../lib/validators";

describe("shared validators", () => {
  it("validates category identity and status", () => {
    assert.equal(categorySchema.safeParse({ name: "Clothing", slug: "clothing", description: "Everyday layers", status: "ACTIVE" }).success, true);
    assert.equal(categorySchema.safeParse({ name: "", slug: "clothing", status: "ACTIVE" }).success, false);
    assert.equal(categorySchema.safeParse({ name: "Clothing", slug: "Clothing", status: "ACTIVE" }).success, false);
    assert.equal(categorySchema.safeParse({ name: "Clothing", slug: "clothing", status: "DELETED" }).success, false);
  });

  it("validates and normalizes exact sellable variants", () => {
    const valid = variantInputSchema.parse({ sku: " nx-hood-blk-s ", name: "Black / S", size: "S", color: "Black", price: "89.00", compareAtPrice: "99.00", stock: 4, status: "ACTIVE", isDefault: true });
    assert.equal(valid.sku, "NX-HOOD-BLK-S");
    assert.equal(variantInputSchema.safeParse({ ...valid, stock: -1 }).success, false);
    assert.equal(variantInputSchema.safeParse({ ...valid, price: "89.001" }).success, false);
    assert.equal(variantInputSchema.safeParse({ ...valid, compareAtPrice: "80.00" }).success, false);
  });

  it("accepts canonical slugs and rejects unsafe variants", () => {
    assert.equal(slugSchema.parse("nike-air-max-270"), "nike-air-max-270");

    for (const slug of ["Nike-Air-Max", "two--hyphens", "../product", "with space"]) {
      assert.equal(slugSchema.safeParse(slug).success, false, slug);
    }
  });

  it("accepts non-negative currency with at most two decimal places", () => {
    for (const value of ["0", "10", "10.5", "10.99"]) {
      assert.equal(currency.safeParse(value).success, true, value);
    }

    for (const value of ["-1", ".99", "10.", "10.999", "NaN"]) {
      assert.equal(currency.safeParse(value).success, false, value);
    }
  });

  it("normalizes sign-in email without altering the password", () => {
    const result = signInSchema.parse({
      email: "  USER@example.com ",
      password: " password ",
    });

    assert.equal(result.email, "USER@example.com");
    assert.equal(result.password, " password ");
  });

  it("requires matching sign-up passwords of at least eight characters", () => {
    assert.equal(
      signUpSchema.safeParse({
        name: "Test User",
        email: "test@example.com",
        password: "password",
        confirmPassword: "password",
      }).success,
      true,
    );

    const mismatch = signUpSchema.safeParse({
      name: "Test User",
      email: "test@example.com",
      password: "password",
      confirmPassword: "different",
    });
    assert.equal(mismatch.success, false);
  });

  it("rejects invalid cart quantities", () => {
    for (const quantity of [0, -1, 1.5]) {
      assert.equal(
        addItemToCartSchema.safeParse({ productId: "product-id", quantity }).success,
        false,
        String(quantity),
      );
    }
  });

  it("validates and trims a complete shipping address", () => {
    const address = shippingAddressSchema.parse({
      fullName: "  Test User  ",
      address: "  123 Market Street  ",
      city: "  Cairo  ",
      postalCode: "  11511  ",
      country: "  Egypt  ",
      phone: "  +20 100 123 4567  ",
    });

    assert.deepEqual(address, {
      fullName: "Test User",
      address: "123 Market Street",
      city: "Cairo",
      postalCode: "11511",
      country: "Egypt",
      phone: "+20 100 123 4567",
    });
  });

  it("rejects incomplete shipping details", () => {
    const result = shippingAddressSchema.safeParse({
      fullName: "A",
      address: "",
      city: "",
      postalCode: "",
      country: "",
    });

    assert.equal(result.success, false);
  });

  it("accepts a shipping address with an optional confirmed map location", () => {
    const address = shippingAddressSchema.parse({
      fullName: "Test User", address: "123 Market Street", city: "Cairo",
      postalCode: "11511", country: "Egypt",
      latitude: 30.0444, longitude: 31.2357, formattedAddress: "Downtown Cairo, Egypt", placeId: "ChIJx8RH2n0FQBQRHIRIz-l1D2E",
    });
    assert.equal(address.latitude, 30.0444);
    assert.equal(address.longitude, 31.2357);
  });

  it("keeps historical addresses without coordinates valid", () => {
    const address = shippingAddressSchema.parse({
      fullName: "Legacy Customer", address: "9 Nile Corniche", city: "Cairo",
      postalCode: "11511", country: "Egypt",
    });
    assert.equal(address.latitude, undefined);
    assert.equal(address.longitude, undefined);
  });

  it("validates optional checkout map locations within Egypt", () => {
    // Cairo — valid.
    assert.equal(shippingLocationSchema.safeParse({ latitude: 30.0444, longitude: 31.2357 }).success, true);
    // Aswan, near the southern edge — still valid.
    assert.equal(shippingLocationSchema.safeParse({ latitude: 24.09, longitude: 32.9 }).success, true);
    // Optional formatted address / place ID accepted alongside coordinates.
    assert.equal(
      shippingLocationSchema.safeParse({ latitude: 30.0444, longitude: 31.2357, formattedAddress: "Downtown Cairo", placeId: "abc123" }).success,
      true,
    );
  });

  it("rejects out-of-range and out-of-Egypt checkout map locations", () => {
    // Latitude/longitude outside the absolute -90..90 / -180..180 bounds.
    assert.equal(shippingLocationSchema.safeParse({ latitude: 95, longitude: 31.2357 }).success, false);
    assert.equal(shippingLocationSchema.safeParse({ latitude: 30.0444, longitude: 185 }).success, false);
    // Valid global coordinates, but nowhere near Egypt (e.g. Tokyo).
    assert.equal(shippingLocationSchema.safeParse({ latitude: 35.6762, longitude: 139.6503 }).success, false);
  });

  it("rejects an incomplete checkout map location (one axis without the other)", () => {
    assert.equal(shippingLocationSchema.safeParse({ latitude: 30.0444 }).success, false);
    assert.equal(shippingLocationSchema.safeParse({ longitude: 31.2357 }).success, false);
  });

  it("accepts only configured checkout payment methods", () => {
    const checkout = {
      fullName: "Test User", address: "123 Market Street", city: "Cairo",
      postalCode: "11511", country: "Egypt", phone: "+201001234567", paymentMethod: "COD",
      shippingMethod: "STANDARD", checkoutKey: "550e8400-e29b-41d4-a716-446655440000",
    };
    assert.equal(checkoutSchema.safeParse(checkout).success, true);
    assert.equal(checkoutSchema.safeParse({ ...checkout, paymentMethod: "PAYMOB" }).success, true);
    assert.equal(checkoutSchema.safeParse({ ...checkout, paymentMethod: "STRIPE" }).success, false);
    assert.equal(checkoutSchema.safeParse({ ...checkout, checkoutKey: "reused-label" }).success, false);
  });

  it("accepts only UUID order identifiers", () => {
    assert.equal(
      orderIdSchema.safeParse("550e8400-e29b-41d4-a716-446655440000").success,
      true,
    );
    assert.equal(orderIdSchema.safeParse("not-an-order-id").success, false);
  });

  it("validates a profile and strips surrounding whitespace", () => {
    const profile = profileSchema.parse({
      name: "  Account Name ",
      fullName: "  Delivery Name ",
      address: "  10 Main Street ",
      city: "  Giza ",
      postalCode: "  12511 ",
      country: "  Egypt ",
      phone: " +201001234567 ",
    });

    assert.equal(profile.name, "Account Name");
    assert.equal(profile.fullName, "Delivery Name");
    assert.equal(profile.address, "10 Main Street");
  });

  it("validates administrator product input and normalizes its SKU", () => {
    const product = adminProductSchema.parse({
      name: "Test Product", slug: "test-product", categoryId: "11111111-1111-4111-8111-111111111111", brand: "Nexora",
      description: "A sufficiently detailed product description.", shortDescription: "A concise product description.",
      images: ["/images/products/test-product.jpg"], price: "49.99", status: "ACTIVE", isFeatured: false,
      variants: [{ sku: "test-01", name: "Default", price: "49.99", stock: "12", status: "ACTIVE", isDefault: true }],
    });
    assert.equal(product.variants[0].stock, 12);
    assert.equal(product.variants[0].sku, "TEST-01");
  });

  it("rejects duplicate SKUs, invalid prices, stock, and statuses", () => {
    const base = {
      name: "Test Product", slug: "test-product", categoryId: "11111111-1111-4111-8111-111111111111", brand: "Nexora",
      description: "A sufficiently detailed product description.", shortDescription: "A concise product description.",
      images: ["/images/products/test.jpg"], price: "49.99", status: "ACTIVE", isFeatured: false,
    };
    const variant = { sku: "SKU-1", name: "Default", price: "49.99", stock: 1, status: "ACTIVE", isDefault: true };
    assert.equal(adminProductSchema.safeParse({ ...base, price: "-1", variants: [variant] }).success, false);
    assert.equal(adminProductSchema.safeParse({ ...base, status: "PUBLIC", variants: [variant] }).success, false);
    assert.equal(adminProductSchema.safeParse({ ...base, variants: [{ ...variant, stock: -1 }] }).success, false);
    assert.equal(adminProductSchema.safeParse({ ...base, variants: [variant, { ...variant, name: "Other", isDefault: false }] }).success, false);
  });
});
