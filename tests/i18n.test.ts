import assert from "node:assert/strict";
import test from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  formatMessage,
  formatProductsFound,
  getIntlLocale,
  getSafeLocale,
  isRtl,
  localizeMessage,
  translations,
  baseTranslations,
} from "../lib/i18n";
import { enumLabel, type EnumGroup } from "../lib/enum-labels";

const root = join(__dirname, "..");

// Plural groups are detected from the dictionary: any base with all six CLDR keys.
const PLURAL_SUFFIXES = ["Zero", "One", "Two", "Few", "Many", "Other"] as const;
const pluralBases = [...new Set(Object.keys(translations.en).filter((k) => k.endsWith("Other")).map((k) => k.slice(0, -5)))].filter((base) => PLURAL_SUFFIXES.every((suffix) => `${base}${suffix}` in translations.en));
const isPluralKey = (key: string) => pluralBases.some((base) => PLURAL_SUFFIXES.some((suffix) => key === base + suffix));

test("English and Arabic dictionaries have identical keys", () => {
  assert.deepEqual(Object.keys(translations.ar).sort(), Object.keys(translations.en).sort());
});

test("no translation value is empty", () => {
  for (const locale of ["en", "ar"] as const) {
    for (const [key, value] of Object.entries(translations[locale])) {
      assert.ok(value.trim().length > 0, `${locale}.${key} is empty`);
    }
  }
});

test("placeholders match between English and Arabic", () => {
  const names = (value: string) => [...value.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  for (const key of Object.keys(translations.en) as (keyof typeof translations.en)[]) {
    // Arabic zero/one/two plural forms legitimately spell the number out.
    if (isPluralKey(key) && /(Zero|One|Two)$/.test(key)) continue;
    assert.deepEqual(names(translations.ar[key]), names(translations.en[key]), `placeholder mismatch for ${key}`);
  }
});

test("plural groups define every CLDR category and keep {count} where required", () => {
  assert.ok(pluralBases.length >= 8, "expected plural groups to be detected");
  for (const base of pluralBases) {
    for (const suffix of PLURAL_SUFFIXES) {
      assert.ok((translations.en as Record<string, string>)[base + suffix], `${base}${suffix} missing`);
    }
    for (const suffix of ["Few", "Many", "Other"]) {
      assert.match((translations.ar as Record<string, string>)[base + suffix], /\{count\}/, `${base}${suffix} (ar) lacks {count}`);
    }
  }
});

test("base and extension dictionaries do not overlap", () => {
  const extra = Object.keys(translations.en).filter((key) => !(key in baseTranslations.en));
  assert.equal(extra.length + Object.keys(baseTranslations.en).length, Object.keys(translations.en).length);
});

test("identical English strings share one Arabic translation", () => {
  const seen = new Map<string, string>();
  for (const key of Object.keys(translations.en) as (keyof typeof translations.en)[]) {
    if (isPluralKey(key)) continue; // plural forms differ by design
    const en = translations.en[key];
    const ar = translations.ar[key];
    const previous = seen.get(en);
    if (previous !== undefined) assert.equal(previous, ar, `inconsistent Arabic for "${en}"`);
    else seen.set(en, ar);
  }
});

test("every Prisma enum value has a localized label", () => {
  const schema = readFileSync(join(root, "prisma/schema.prisma"), "utf8");
  const groups: Record<string, EnumGroup> = {
    OrderStatus: "orderStatus",
    PaymentStatus: "paymentStatus",
    PaymentMethod: "paymentMethod",
    ShippingMethod: "shippingMethod",
    DiscountType: "discountType",
    InventoryReason: "inventoryReason",
    SupportConversationStatus: "conversationStatus",
    SupportSenderRole: "senderRole",
    SupportCategory: "supportCategory",
    PaymentProvider: "paymentProvider",
    ReconciliationCaseStatus: "reconciliationStatus",
    ReconciliationReason: "reconciliationReason",
  };
  for (const [enumName, group] of Object.entries(groups)) {
    const body = new RegExp(`enum ${enumName} \\{([^}]*)\\}`).exec(schema)?.[1] ?? "";
    const values = body.split(/\s+/).filter(Boolean);
    assert.ok(values.length > 0, `enum ${enumName} not found`);
    for (const value of values) {
      for (const locale of ["en", "ar"] as const) {
        const label = enumLabel(locale, group, value);
        assert.notEqual(label, value, `${enumName}.${value} has no ${locale} label`);
      }
    }
  }
  for (const value of ["DRAFT", "ACTIVE", "ARCHIVED"]) assert.notEqual(enumLabel("ar", "entityStatus", value), value);
});

test("every server message literal has an Arabic translation", () => {
  const files = ["lib/validators.ts", "lib/commerce/checkout.ts", "lib/commerce/money.ts", "lib/cart-core.ts", "lib/admin/inventory.ts", "app/api/admin/products/images/route.ts", ...readdirSync(join(root, "lib/actions")).filter((f) => f.endsWith(".ts")).map((f) => `lib/actions/${f}`)];
  const literal = /(?:message|error|reason)\s*:\s*"((?:[^"\\]|\\.){6,})"|CommerceError\("[A-Z_]+",\s*"((?:[^"\\]|\\.)+)"\)|\.(?:min|max|regex|email|url|positive|int|nonnegative|refine|superRefine)\([^)]*?"([A-Z][^"]{5,})"/g;
  const missing = new Set<string>();
  for (const file of files) {
    const source = readFileSync(join(root, file), "utf8");
    for (const match of source.matchAll(literal)) {
      const text = (match[1] ?? match[2] ?? match[3]).replace(/\\'/g, "'");
      if (!/[a-z]/.test(text) || !text.includes(" ")) continue;
      if (localizeMessage("ar", text) === text) missing.add(`${file}: ${text}`);
    }
  }
  assert.deepEqual([...missing], [], "server messages without Arabic translation");
});

test("localizeMessage handles exact, template and sentence-list messages", () => {
  assert.equal(localizeMessage("en", "Cart not found"), "Cart not found");
  assert.equal(localizeMessage("ar", "Cart not found"), translations.ar.srvCartNotFound);
  assert.equal(localizeMessage("ar", "Only 3 item(s) available in stock"), "المتوفر في المخزون 3 فقط");
  assert.equal(localizeMessage("ar", "SAVE10 applied."), "تم تطبيق SAVE10.");
  const multi = localizeMessage("ar", "A price changed: Cap · Red changed from 10 to 12. Mug · Blue changed from 5 to 6. Review your cart before ordering.");
  assert.ok(!/changed from/.test(multi), multi);
  assert.equal(localizeMessage("ar", "Totally unknown message"), "Totally unknown message");
  assert.equal(localizeMessage("ar", ""), "");
});

test("brand name stays in Latin script in Arabic copy", () => {
  assert.ok(!Object.values(translations.ar).some((v) => v.includes("نكزورا")));
});

test("locale helpers", () => {
  assert.equal(getSafeLocale("fr"), "en");
  assert.equal(getSafeLocale("ar"), "ar");
  assert.equal(isRtl("ar"), true);
  assert.equal(isRtl(undefined), false);
  assert.equal(getIntlLocale("ar"), "ar-EG");
});

test("formatMessage replaces known placeholders only", () => {
  assert.equal(formatMessage("Page {page} of {total}", { page: 2, total: 5 }), "Page 2 of 5");
  assert.equal(formatMessage("Hi {x}", {}), "Hi {x}");
});

test("product count uses correct plural form per locale", () => {
  assert.equal(formatProductsFound("en", 1), "1 product found");
  assert.equal(formatProductsFound("en", 4), "4 products found");
  assert.equal(formatProductsFound("ar", 1), translations.ar.productsFoundOne);
  assert.equal(formatProductsFound("ar", 2), translations.ar.productsFoundTwo);
  assert.equal(formatProductsFound("ar", 0), translations.ar.productsFoundZero);
  assert.match(formatProductsFound("ar", 5), /منتجات/);
  assert.match(formatProductsFound("ar", 25), /منتجًا/);
});
