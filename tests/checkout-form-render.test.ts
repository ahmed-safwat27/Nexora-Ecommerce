// Phase 4E: server-render of the REAL checkout form (react-dom/server). This verifies the markup the form
// produces for a given set of saved addresses: preselection, which map pin travels with the selected address,
// the delivery-notes field, the opt-in box, and the Arabic/English text. It is NOT a browser test: no click,
// no hydration, no effect and no geocoding runs here, so interactive switching is verified through the pure
// state model (tests/checkout-saved-addresses.test.ts) plus the structural guards, not by simulating a browser.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { before, describe, it } from "node:test";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { AddressView } from "../lib/addresses/mapping";
import type { Locale } from "../lib/i18n";
import { addressViewToShipping } from "../lib/checkout/saved-addresses";

const view = (over: Partial<AddressView> & { id: string }): AddressView => ({
  label: null, fullName: "Nora Ali", address: "12 Tahrir St", city: "Cairo", postalCode: "11511", country: "Egypt",
  phone: "+201001234567", isDefault: false, location: null, ...over,
});
const HOME = view({ id: "11111111-1111-4111-8111-111111111111", label: "Home", isDefault: true, location: { latitude: 30.0444, longitude: 31.2357, formattedAddress: "12 Tahrir St, Cairo", placeId: "home-place" } });
const WORK = view({ id: "22222222-2222-4222-8222-222222222222", label: "Work", fullName: "Omar Said", address: "77 Work Road", city: "Giza", postalCode: "12311", phone: null, location: { latitude: 30.0131, longitude: 31.2089 } });
const NOPIN = view({ id: "33333333-3333-4333-8333-333333333333", address: "5 Garden Street", city: "Alexandria", postalCode: "21500" });

const CART = {
  items: [{ productId: "p", variantId: "v", sku: "S", variantName: "Default", name: "Item", slug: "item", image: "/i.jpg", price: "100.00", quantity: 1 }],
  itemsPrice: "100.00", shippingPrice: "75.00", taxPrice: "0.00", discountPrice: "0.00", totalPrice: "175.00", currency: "EGP",
};

type Props = Record<string, unknown>;
let CheckoutForm: ComponentType<Props>;
let LocaleProvider: ComponentType<{ locale: Locale; children?: React.ReactNode }>;

before(async () => {
  const req = createRequire(__filename);
  const stub = (id: string, exports: unknown) => { const file = id.startsWith(".") || path.isAbsolute(id) ? id : req.resolve(id); req.cache[file] = { id: file, filename: file, loaded: true, exports } as never; };
  process.env.DATABASE_URL ??= "postgresql://dummy:dummy@localhost:1/dummy";
  stub("server-only", {});
  stub("next/cache", { revalidatePath() {}, updateTag() {}, revalidateTag() {}, unstable_cache: (fn: unknown) => fn, cacheTag() {}, cacheLife() {} });
  stub(path.resolve(__dirname, "../auth.ts"), { auth: async () => null });
  CheckoutForm = (await import("../components/checkout/checkout-form")).CheckoutForm as unknown as ComponentType<Props>;
  LocaleProvider = (await import("../components/shared/locale-provider")).LocaleProvider as never;
});

function render(locale: Locale, props: Props) {
  return renderToStaticMarkup(createElement(LocaleProvider, { locale }, createElement(CheckoutForm, { cart: CART, checkoutKey: "44444444-4444-4444-8444-444444444444", paymobEnabled: false, ...props })));
}
const hidden = (html: string, name: string) => new RegExp(`<input[^>]*type="hidden"[^>]*name="${name}"[^>]*>`).exec(html)?.[0];
const hiddenValue = (html: string, name: string) => /value="([^"]*)"/.exec(hidden(html, name) ?? "")?.[1];
const saved = [HOME, WORK, NOPIN];

describe("4E checkout form render: saved addresses", () => {
  it("shows every saved address with the default preselected, and fills the form from it", () => {
    const html = render("en", { address: addressViewToShipping(HOME), savedAddresses: saved, initialSelectedAddressId: HOME.id });
    assert.match(html, /role="radiogroup"/);
    // React orders attributes itself, so each radio tag is read attribute by attribute.
    const tags = [...html.matchAll(/<input type="radio"[^>]*name="addressChoice"[^>]*>/g)].map((m) => m[0]);
    assert.equal(tags.length, 4, "three saved addresses plus 'use a new address'");
    const radios = tags.map((tag) => [/value="([^"]*)"/.exec(tag)?.[1], /checked=""/.test(tag)]);
    assert.deepEqual(radios, [[HOME.id, true], [WORK.id, false], [NOPIN.id, false], ["", false]]);
    assert.equal(hiddenValue(html, "savedAddressId"), HOME.id);
    assert.match(html, /name="fullName"[^>]*value="Nora Ali"|value="Nora Ali"[^>]*name="fullName"/);
    assert.match(html, /value="12 Tahrir St"/);
    assert.match(html, /Home/);
    assert.match(html, />Default</);
  });

  it("the selected address's own pin is what travels with the form (and no other address's pin)", () => {
    const home = render("en", { address: addressViewToShipping(HOME), savedAddresses: saved, initialSelectedAddressId: HOME.id });
    assert.equal(hiddenValue(home, "latitude"), "30.0444");
    assert.equal(hiddenValue(home, "longitude"), "31.2357");
    assert.equal(hiddenValue(home, "placeId"), "home-place");

    const work = render("en", { address: addressViewToShipping(WORK), savedAddresses: saved, initialSelectedAddressId: WORK.id });
    assert.equal(hiddenValue(work, "savedAddressId"), WORK.id);
    assert.equal(hiddenValue(work, "latitude"), "30.0131");
    assert.equal(work.includes("30.0444"), false, "the other address's pin is absent");
    assert.equal(work.includes("home-place"), false);
    assert.equal(work.includes("+201001234567"), false, "and so is its phone");
  });

  it("an address without a pin submits no coordinates at all", () => {
    const html = render("en", { address: addressViewToShipping(NOPIN), savedAddresses: saved, initialSelectedAddressId: NOPIN.id });
    for (const name of ["latitude", "longitude", "formattedAddress", "placeId"]) {
      const value = hiddenValue(html, name);
      assert.ok(value === undefined || value === "", `${name} is empty`);
    }
  });

  it("an unmodified saved address offers no 'save' box (nothing to add), and nothing is pre-checked", () => {
    const html = render("en", { address: addressViewToShipping(HOME), savedAddresses: saved, initialSelectedAddressId: HOME.id });
    assert.equal(html.includes('name="saveAddress"'), false);
    assert.equal(html.includes("You edited this address"), false);
    assert.equal(/<input[^>]*type="checkbox"[^>]*checked/.test(html), false);
  });
});

describe("4E checkout form render: no saved addresses (legacy fallback)", () => {
  const legacy = { fullName: "Legacy Person", address: "1 Legacy Street", city: "Cairo", postalCode: "11511", country: "Egypt", phone: "+201001234567" };

  it("keeps the single-address form: no picker, no selected id, legacy values pre-filled", () => {
    const html = render("en", { address: legacy, savedAddresses: [], initialSelectedAddressId: null });
    assert.equal(html.includes("radiogroup"), false);
    assert.equal(hiddenValue(html, "savedAddressId"), "");
    assert.match(html, /value="1 Legacy Street"/);
  });

  it("offers the opt-in save box, unchecked", () => {
    const html = render("en", { address: legacy, savedAddresses: [], initialSelectedAddressId: null });
    const box = /<input[^>]*name="saveAddress"[^>]*>/.exec(html)?.[0];
    assert.ok(box, "the box is offered");
    assert.match(box, /type="checkbox"/);
    assert.match(box, /value="true"/);
    assert.equal(/checked/.test(box), false, "never pre-checked");
    assert.match(html, /Save this address to my address book/);
  });

  it("works with no address props at all (customer with nothing saved and no legacy value)", () => {
    const html = render("en", {});
    assert.equal(hiddenValue(html, "savedAddressId"), "");
    assert.match(html, /name="deliveryNotes"/);
  });
});

describe("4E checkout form render: delivery notes", () => {
  it("is an optional, labelled, length-limited textarea that follows the text direction, apart from the street field", () => {
    const html = render("en", { address: addressViewToShipping(HOME), savedAddresses: saved, initialSelectedAddressId: HOME.id });
    const area = /<textarea[^>]*>[\s\S]*?<\/textarea>/.exec(html)?.[0] ?? "";
    assert.match(area, /name="deliveryNotes"/);
    assert.match(area, /maxLength="300"|maxlength="300"/i);
    assert.match(area, /dir="auto"/);
    assert.match(area, /id="deliveryNotes"/);
    assert.equal(/required/.test(area), false, "optional");
    assert.match(html, /<label[^>]*for="deliveryNotes"[^>]*>Delivery notes \(optional\)<\/label>/);
    assert.match(html, /id="deliveryNotes-help"/);
    assert.match(html, /name="address"/, "the street address stays a separate field");
  });
});

describe("4E checkout form render: Arabic and English", () => {
  const props = { address: addressViewToShipping(HOME), savedAddresses: saved, initialSelectedAddressId: HOME.id };

  it("English renders English interface text", () => {
    const html = render("en", props);
    for (const text of ["Delivery address", "Use a new address", "Delivery notes (optional)", "Your saved addresses"]) assert.ok(html.includes(text), text);
    assert.equal(/[\u0600-\u06FF]/.test(html.replace(/dir="auto"/g, "")), false, "no Arabic UI text in the English render");
  });

  it("Arabic renders Arabic interface text for the new controls", () => {
    const html = render("ar", props);
    for (const text of ["عنوان التوصيل", "استخدام عنوان جديد", "ملاحظات التوصيل (اختياري)", "عناوينك المحفوظة"]) assert.ok(html.includes(text), text);
    assert.equal(html.includes("Delivery notes (optional)"), false);
  });

  it("the new controls carry no physical left/right layout, so RTL mirrors them and LTR is unchanged", () => {
    const html = render("ar", props);
    const picker = html.slice(html.indexOf('role="radiogroup"'), html.indexOf("</fieldset>"));
    assert.equal(/class="[^"]*\b(?:ml|mr|pl|pr|left|right|text-left|text-right)-/.test(picker), false);
    assert.match(picker, /dir="auto"/, "address text follows its own script");
  });
});
