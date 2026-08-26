import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { SECURITY_HEADERS, applySecurityHeaders, contentSecurityPolicy } from "../lib/security-headers";

describe("security headers", () => {
  it("contains unique header names", () => {
    const names = SECURITY_HEADERS.map(({ key }) => key.toLowerCase());
    assert.equal(new Set(names).size, names.length);
  });

  it("blocks framing, MIME sniffing, and sensitive browser capabilities", () => {
    const headers = Object.fromEntries(
      SECURITY_HEADERS.map(({ key, value }) => [key, value]),
    );

    assert.equal(headers["X-Frame-Options"], "DENY");
    assert.equal(headers["X-Content-Type-Options"], "nosniff");
    assert.match(headers["Permissions-Policy"], /camera=\(\)/);
    assert.match(headers["Permissions-Policy"], /microphone=\(\)/);
    assert.match(headers["Permissions-Policy"], /geolocation=\(\)/);
  });

  it("builds a nonce-based policy without an inline-script bypass", () => {
    const policy = contentSecurityPolicy("fixed-nonce");
    assert.match(policy, /script-src 'self' 'nonce-fixed-nonce' 'strict-dynamic'/);
    assert.match(policy, /frame-ancestors 'none'/);
    assert.doesNotMatch(policy, /unsafe-inline/);
  });

  it("adds HSTS for production responses", () => {
    const headers = new Headers();
    applySecurityHeaders(headers, "fixed-nonce", "production");
    assert.equal(headers.get("Strict-Transport-Security"), "max-age=63072000; includeSubDomains; preload");
  });
});
