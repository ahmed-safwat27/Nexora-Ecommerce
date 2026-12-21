import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  GOOGLE_MAPS_FONT_ORIGIN,
  GOOGLE_MAPS_STYLE_ORIGIN,
  SECURITY_HEADERS,
  applySecurityHeaders,
  contentSecurityPolicy,
} from "../lib/security-headers";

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

describe("security headers: Google Maps compatibility (Phase 4A)", () => {
  const directive = (policy: string, name: string) =>
    policy.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name} `)) ?? "";

  it("adds only the documented Maps origins, each scoped to the directive that needs it", () => {
    const policy = contentSecurityPolicy("n");
    assert.equal(GOOGLE_MAPS_STYLE_ORIGIN, "https://fonts.googleapis.com");
    assert.equal(GOOGLE_MAPS_FONT_ORIGIN, "https://fonts.gstatic.com");
    assert.match(directive(policy, "style-src"), /https:\/\/fonts\.googleapis\.com$/);
    assert.match(directive(policy, "font-src"), /https:\/\/fonts\.gstatic\.com$/);
    assert.equal(directive(policy, "worker-src"), "worker-src blob:");
  });

  it("keeps self-hosted fonts working (font-src still allows 'self' and data:)", () => {
    const fontSrc = directive(contentSecurityPolicy("n"), "font-src");
    assert.match(fontSrc, /'self'/);
    assert.match(fontSrc, /data:/);
  });

  it("does not weaken script-src: nonce + strict-dynamic only, no hosts, no unsafe-*", () => {
    const scriptSrc = directive(contentSecurityPolicy("n"), "script-src");
    assert.equal(scriptSrc, "script-src 'self' 'nonce-n' 'strict-dynamic'");
    assert.doesNotMatch(contentSecurityPolicy("n"), /unsafe-inline|unsafe-eval/);
  });

  it("only allows 'unsafe-eval' in development, as before", () => {
    assert.match(directive(contentSecurityPolicy("n", true), "script-src"), /'unsafe-eval'/);
    assert.doesNotMatch(directive(contentSecurityPolicy("n", false), "script-src"), /unsafe-eval/);
  });

  it("uses no wildcards or Google umbrella domains anywhere", () => {
    const policy = contentSecurityPolicy("n");
    assert.doesNotMatch(policy, /\*/);
    assert.doesNotMatch(policy, /google\.com|googleapis\.com\b(?!\s|;|$)|gstatic\.com\b(?!\s|;|$)/);
    assert.doesNotMatch(policy, /maps\.googleapis\.com/, "scripts are trusted via strict-dynamic, not by host");
  });

  it("preserves every pre-existing directive", () => {
    const policy = contentSecurityPolicy("n");
    for (const expected of [
      "default-src 'self'",
      "img-src 'self' blob: data: https:",
      "connect-src 'self' https:",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
      "upgrade-insecure-requests",
    ]) {
      assert.ok(policy.split("; ").includes(expected), `missing: ${expected}`);
    }
  });

  it("keeps geolocation disabled: there is no 'use my current location' feature in the picker", () => {
    const permissions = SECURITY_HEADERS.find(({ key }) => key === "Permissions-Policy")?.value ?? "";
    assert.match(permissions, /geolocation=\(\)/);
  });

  it("is delivered through the proxy on every request, with the nonce shared by CSP and request headers", () => {
    const requestHeaders = new Headers();
    const responseHeaders = new Headers();
    applySecurityHeaders(responseHeaders, "shared", "production");
    applySecurityHeaders(requestHeaders, "shared", "production");
    for (const headers of [requestHeaders, responseHeaders]) {
      assert.match(headers.get("Content-Security-Policy") ?? "", /worker-src blob:/);
      assert.match(headers.get("Content-Security-Policy") ?? "", /'nonce-shared'/);
    }
  });
});
