import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  getSafeCallbackUrl,
  isPublicStorefrontPath,
  isAdminRole,
  isPublicWebhookPath,
} from "../lib/auth-utils";

describe("isPublicWebhookPath", () => {
  it("allows only the HMAC-verified Paymob callback", () => {
    assert.equal(isPublicWebhookPath("/api/payments/paymob/webhook"), true);
    assert.equal(isPublicWebhookPath("/api/payments/paymob/success"), false);
    assert.equal(isPublicWebhookPath("/api/payments/paymob/webhook/extra"), false);
  });
});

describe("getSafeCallbackUrl", () => {
  it("keeps safe application-relative URLs", () => {
    assert.equal(getSafeCallbackUrl("/cart?from=signin#summary"), "/cart?from=signin#summary");
  });

  it("uses the fallback for missing and malformed values", () => {
    assert.equal(getSafeCallbackUrl(null), "/");
    assert.equal(getSafeCallbackUrl(""), "/");
    assert.equal(getSafeCallbackUrl("cart"), "/");
    assert.equal(getSafeCallbackUrl("/%"), "/");
  });

  it("blocks external and protocol-relative redirects", () => {
    for (const value of [
      "https://example.com",
      "http://example.com",
      "ftp://example.com",
      "//example.com/path",
      "\\\\example.com\\path",
      "/\\example.com/path",
      "/%2F%2Fexample.com/path",
      "/%5Cexample.com/path",
      "/%00/path",
    ]) {
      assert.equal(getSafeCallbackUrl(value), "/", value);
    }
  });

  it("honors a caller-provided fallback", () => {
    assert.equal(getSafeCallbackUrl("https://example.com", "/signin"), "/signin");
  });
});

describe("isPublicStorefrontPath", () => {
  it("allows only the intended storefront routes", () => {
    for (const pathname of [
      "/",
      "/product",
      "/product/nike-air-max",
      "/categories",
      "/categories/clothing",
      "/cart",
      "/search",
      "/api/locale",
      "/api/search",
      "/robots.txt",
      "/sitemap.xml",
      "/images/product.jpg",
      "/favicon.ico",
    ]) {
      assert.equal(isPublicStorefrontPath(pathname), true, pathname);
    }
  });

  it("does not treat similarly prefixed protected routes as public", () => {
    for (const pathname of [
      "/products",
      "/product-admin",
      "/cart-admin",
      "/checkout",
      "/order/123",
      "/images-private",
      "/api/locale/admin",
      "/api/locale/",
      "/api/locales",
      "/api/searchx",
      "/api/search/",
      "/API/locale",
      "/api/search/export",
      "/api/admin/notifications",
      "/api/support/conversation",
    ]) {
      assert.equal(isPublicStorefrontPath(pathname), false, pathname);
    }
  });
});

describe("isAdminRole", () => {
  it("grants access only to the exact ADMIN role", () => {
    assert.equal(isAdminRole("ADMIN"), true);
    assert.equal(isAdminRole("USER"), false);
    assert.equal(isAdminRole("admin"), false);
    assert.equal(isAdminRole(null), false);
  });
});
