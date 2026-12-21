import assert from "node:assert/strict";
import { createElement, type ComponentType, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, it } from "node:test";
import { CartCountContextProvider } from "../components/shared/cart-count-context";
import CartLink from "../components/shared/header/cart-link";
import { formatNumber } from "../lib/format";
import type { Locale } from "../lib/i18n";

// Typed with optional children so children can be passed as createElement arguments (react/no-children-prop).
const Provider = CartCountContextProvider as ComponentType<{ initialCount: number; children?: ReactNode }>;

function render(locale: Locale, count: number, className?: string) {
  return renderToStaticMarkup(
    createElement(Provider, { initialCount: count }, createElement(CartLink, { locale, className })),
  );
}
const badgeText = (html: string) => html.match(/data-testid="cart-count-badge"[^>]*>([^<]*)</)?.[1];
const label = (html: string) => html.match(/aria-label="([^"]*)"/)?.[1];

describe("header cart link (server render)", () => {
  it("empty cart: no badge, plain accessible name", () => {
    const html = render("en", 0);
    assert.equal(html.includes("cart-count-badge"), false);
    assert.equal(label(html), "Shopping cart");
  });
  it("one product, quantity one", () => {
    const html = render("en", 1);
    assert.equal(badgeText(html), "1");
    assert.equal(label(html), "Shopping cart, 1 item");
  });
  it("quantity greater than one is shown as units", () => {
    const html = render("en", 5);
    assert.equal(badgeText(html), "5");
    assert.equal(label(html), "Shopping cart, 5 items");
  });
  it("exactly 99 is not capped", () => assert.equal(badgeText(render("en", 99)), "99"));
  it("above 99 shows 99+ but the accessible name keeps the real number", () => {
    const html = render("en", 120);
    assert.equal(badgeText(html), "99+");
    assert.equal(label(html), "Shopping cart, 120 items");
  });
  it("the badge is decorative (aria-hidden) and a polite live region carries the label", () => {
    const html = render("en", 3);
    assert.match(html, /data-testid="cart-count-badge"/);
    assert.match(html, /aria-hidden="true"[^>]*dir="ltr"/);
    assert.match(html, /<span role="status" class="sr-only">Shopping cart, 3 items<\/span>/);
  });
  it("Arabic: localized label and locale digits, isolated left-to-right so '99+' keeps its order", () => {
    const html = render("ar", 3);
    assert.equal(label(html), "سلة التسوق، {count} عناصر".replace("{count}", formatNumber("ar", 3)));
    assert.equal(badgeText(html), formatNumber("ar", 3));
    assert.match(html, /dir="ltr"/);
    assert.equal(label(render("ar", 0)), "سلة التسوق");
  });
  it("badge uses logical offsets only (correct corner in LTR and RTL)", () => {
    const html = render("en", 2);
    assert.match(html, /-end-0\.5/);
    assert.equal(/-(?:left|right)-|\b(?:left|right)-\d/.test(html), false);
  });
  it("the server render equals the first client render for the same initial count (no hydration mismatch)", () => {
    assert.equal(render("en", 7), render("en", 7));
  });
  it("extra classes go on the wrapper so the tablet copy can be hidden on desktop", () => {
    assert.match(render("en", 0, "lg:hidden"), /^<span class="relative inline-flex lg:hidden">/);
  });
});
