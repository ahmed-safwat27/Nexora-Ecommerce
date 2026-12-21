import { extraEn } from "@/lib/i18n-dictionaries/en";
import { extraAr } from "@/lib/i18n-dictionaries/ar";

export const LOCALES = ["en", "ar"] as const;
export type Locale = (typeof LOCALES)[number];

export const DEFAULT_LOCALE: Locale = "en";
export const LOCALE_COOKIE = "locale";

export function getSafeLocale(locale: string | null | undefined): Locale {
  return locale === "ar" ? "ar" : "en";
}

export function isRtl(locale: string | null | undefined): boolean {
  return getSafeLocale(locale) === "ar";
}

const baseTranslations = {
  en: {
    home: "Home",
    shop: "Shop",
    categories: "Categories",
    search: "Search",
    cart: "Cart",
    account: "Account",
    support: "Support",
    notifications: "Notifications",
    signIn: "Sign in",
    register: "Register",
    signOut: "Sign out",
    explore: "Explore Nexora",
    appearance: "Appearance",
    loading: "Loading...",
    myAccount: "My account",
    administration: "Administration",
    heroBadge: "Nexora · Edition 01",
    heroTitle: "Ordinary objects.",
    heroTitleAccent: "Unmistakably yours.",
    heroText: "Clothing, carry pieces, and daily objects reframed through confident form and useful detail.",
    exploreAll: "Explore all objects",
    browseCategories: "Browse categories",
    findYourDirection: "Find your direction",
    exploreByCategory: "Explore by category",
    categoryDescription: "Discover objects in this Nexora category.",
    featured: "Objects in focus",
    newest: "Newest objects",
    viewAll: "View all",
    shopNewest: "Shop newest",
    theNexoraApproach: "The Nexora approach",
    usefulFirstExpressiveAlways: "Useful first. Expressive always.",
    brandStoryText: "We present familiar products as deliberate objects—clear in purpose, confident in form, and easy to make part of your everyday.",
    serverVerifiedAvailability: "Server-verified availability",
    priceAndStockChecked: "Price and stock are checked before ordering.",
    exactOptionClearChoice: "Exact option, clear choice",
    selectedSizeColorFollowsCart: "Your selected size or color follows the cart.",
    recentlyReleased: "Recently released",
    newestObjects: "Newest objects",
    continueExploring: "Continue exploring",
    findObjectFeelsLikeYours: "Find the object that feels like yours.",
    openTheCatalog: "Open the catalog",
    searchPlaceholder: "Search objects, categories, or SKU",
    viewAllResultsFor: "View all results for",
    noResults: "No results found",
    addToCart: "Add to cart",
    quickView: "Quick view",
    outOfStock: "Out of stock",
    sale: "Sale",
    new: "New",
    limitedEdition: "Limited edition",
    selectOptions: "Select options",
    viewing: "Viewing",
    shoppingCart: "Shopping cart",
    cartEmpty: "Your cart is empty",
    cartEmptyDescription: "Looks like you haven't added anything yet.",
    continueShopping: "Continue shopping",
    proceedToCheckout: "Proceed to checkout",
    subtotal: "Subtotal",
    shipping: "Shipping",
    tax: "Tax",
    total: "Total",
    footerTagline: "Expressive, useful objects for everyday life—presented with clarity, not noise.",
    footerExplore: "Explore",
    footerShopAll: "Shop all",
    footerCategories: "Categories",
    footerCart: "Cart",
    footerAccount: "Account",
    footerOrders: "Orders",
    footerProfile: "Profile",
    copyright: "NEXORA. All rights reserved.",
    designedForEveryday: "Designed for everyday expression.",
    skipToMainContent: "Skip to main content",
    everydayObjectsDesignedWithIntent: "Everyday objects. Designed with intent.",
    from: "from",
    inStock: "In stock",
    lowStock: "Low stock",
    outOfStockLabel: "Out of stock",
    newBadge: "New",
    viewProduct: "View product",
    nothingMatched: "Nothing matched",
    noProductsMatchFilters: "No products match your filters",
    tryBroaderSearch: "Try a broader search or different keywords.",
    clearAndExplore: "Clear & explore",
    browseCategoriesCatalog: "Browse categories",
    chooseLanguage: "Choose language",
    languageCurrent: "Current",
    languageChanging: "Changing...",
    languageChangeFailed: "Failed to change language",
    languageNetworkError: "Network error - unable to change language",
    breadcrumb: "Breadcrumb",
    primaryNavigation: "Primary navigation",
    mobileNavigation: "Mobile navigation",
    openNavigationMenu: "Open navigation menu",
    searchCatalog: "Search catalog",
    navigateStoreDescription: "Navigate the store, account, and appearance settings.",
    searchProducts: "Search products",
    searchSuggestions: "Search suggestions",
    searchNameBrandCategory: "Search name, brand, or category",
    shopProducts: "Shop products",
    catalogEyebrow: "Nexora catalog",
    catalogTitle: "Find your next object.",
    catalogIntro: "Search product names, descriptions, brands, categories, or an exact SKU. Filters stay in the URL so you can return or share them.",
    allCategories: "All categories",
    sortProducts: "Sort products",
    sortNewest: "Newest",
    sortPriceLow: "Price: low to high",
    sortPriceHigh: "Price: high to low",
    apply: "Apply",
    resultsFor: "Results for",
    allProducts: "All products",
    searching: "Searching…",
    productsFoundZero: "0 products found",
    productsFoundOne: "1 product found",
    productsFoundTwo: "{count} products found",
    productsFoundFew: "{count} products found",
    productsFoundMany: "{count} products found",
    productsFoundOther: "{count} products found",
    clearFilters: "Clear filters",
    searchLoadError: "Something went wrong loading results. Showing the last successful results — try adjusting your search again.",
    productResultPages: "Product result pages",
    previous: "Previous",
    next: "Next",
    pageOf: "Page {page} of {total}",
    productNotFound: "Product not found",
    byBrand: "By {brand}",
    verifiedBeforeOrdering: "Verified before ordering",
    verifiedBeforeOrderingText: "Price and availability are checked by the server.",
    clearDeliveryHandoff: "Clear delivery handoff",
    clearDeliveryHandoffText: "Shipping and tax appear in your cart before checkout.",
    theObject: "The object",
    description: "Description",
    availableOptions: "Available options",
    skuLabel: "SKU",
    sizeLabel: "Size",
    keepExploring: "Keep exploring",
    moreFromCategory: "More from {category}",
    previously: "Previously",
  },
  ar: {
    home: "الرئيسية",
    shop: "المتجر",
    categories: "الفئات",
    search: "بحث",
    cart: "السلة",
    account: "الحساب",
    support: "الدعم",
    notifications: "الإشعارات",
    signIn: "تسجيل الدخول",
    register: "إنشاء حساب",
    signOut: "تسجيل الخروج",
    explore: "استكشف Nexora",
    appearance: "المظهر",
    loading: "جارٍ التحميل...",
    myAccount: "حسابي",
    administration: "الإدارة",
    heroBadge: "Nexora · الإصدار 01",
    heroTitle: "أشياء عادية.",
    heroTitleAccent: "لكنها تشبهك تمامًا.",
    heroText: "ملابس وحقائب وأغراض يومية بتصميم واثق وتفاصيل عملية.",
    exploreAll: "استكشف كل القطع",
    browseCategories: "تصفح الفئات",
    findYourDirection: "اختر وجهتك",
    exploreByCategory: "استكشف حسب الفئة",
    categoryDescription: "اكتشف الأشياء في هذه الفئة من Nexora.",
    featured: "قطع مختارة",
    newest: "أحدث القطع",
    viewAll: "عرض الكل",
    shopNewest: "تسوّق الأحدث",
    theNexoraApproach: "نهج Nexora",
    usefulFirstExpressiveAlways: "العملية أولًا، والتعبير دائمًا.",
    brandStoryText: "نقدّم المنتجات المألوفة كقطع مدروسة، واضحة الغرض وواثقة الشكل وسهلة الدمج في يومك.",
    serverVerifiedAvailability: "توفّر مؤكد",
    priceAndStockChecked: "نتحقق من السعر والمخزون قبل تأكيد طلبك.",
    exactOptionClearChoice: "الخيار الدقيق، قرار واضح",
    selectedSizeColorFollowsCart: "يبقى المقاس أو اللون الذي اخترته محفوظًا في سلتك.",
    recentlyReleased: "وصل حديثًا",
    newestObjects: "أحدث القطع",
    continueExploring: "واصل الاستكشاف",
    findObjectFeelsLikeYours: "اعثر على القطعة التي تشبهك.",
    openTheCatalog: "افتح الكتالوج",
    searchPlaceholder: "ابحث عن المنتجات أو الفئات أو رمز SKU",
    viewAllResultsFor: "عرض كل النتائج عن",
    noResults: "لم يتم العثور على نتائج",
    addToCart: "أضف إلى السلة",
    quickView: "عرض سريع",
    outOfStock: "نفد المخزون",
    sale: "خصم",
    new: "جديد",
    limitedEdition: "إصدار محدود",
    selectOptions: "اختر الخيارات",
    viewing: "عرض",
    shoppingCart: "سلة التسوق",
    cartEmpty: "سلة التسوق فارغة",
    cartEmptyDescription: "لم تضف أي منتجات إلى سلتك بعد.",
    continueShopping: "متابعة التسوق",
    proceedToCheckout: "إتمام الشراء",
    subtotal: "المجموع الفرعي",
    shipping: "الشحن",
    tax: "الضريبة",
    total: "الإجمالي",
    footerTagline: "قطع عملية بطابع مميز لحياتك اليومية، نعرضها بوضوح وبلا ضجيج.",
    footerExplore: "استكشف",
    footerShopAll: "تسوق الكل",
    footerCategories: "الفئات",
    footerCart: "السلة",
    footerAccount: "الحساب",
    footerOrders: "الطلبات",
    footerProfile: "الملف الشخصي",
    copyright: "NEXORA. جميع الحقوق محفوظة.",
    designedForEveryday: "مصمّمة لتعبّر عنك كل يوم.",
    skipToMainContent: "تخطَّ إلى المحتوى الرئيسي",
    everydayObjectsDesignedWithIntent: "أغراض يومية بتصميم مدروس.",
    from: "ابتداءً من",
    inStock: "متوفر",
    lowStock: "كمية محدودة",
    outOfStockLabel: "نفد المخزون",
    newBadge: "جديد",
    viewProduct: "عرض المنتج",
    nothingMatched: "لا توجد نتائج مطابقة",
    noProductsMatchFilters: "لا توجد منتجات تطابق عوامل التصفية المحددة",
    tryBroaderSearch: "جرب بحثًا أوسع أو كلمات مختلفة.",
    clearAndExplore: "مسح التصفية وتصفّح المنتجات",
    browseCategoriesCatalog: "تصفح الفئات",
    chooseLanguage: "اختر اللغة",
    languageCurrent: "الحالية",
    languageChanging: "جارٍ التغيير...",
    languageChangeFailed: "تعذّر تغيير اللغة",
    languageNetworkError: "خطأ في الاتصال، تعذّر تغيير اللغة",
    breadcrumb: "مسار التنقل",
    primaryNavigation: "التنقل الرئيسي",
    mobileNavigation: "التنقل في الجوال",
    openNavigationMenu: "فتح قائمة التنقل",
    searchCatalog: "البحث في الكتالوج",
    navigateStoreDescription: "تنقّل في المتجر وإعدادات الحساب والمظهر.",
    searchProducts: "البحث عن المنتجات",
    searchSuggestions: "اقتراحات البحث",
    searchNameBrandCategory: "ابحث بالاسم أو العلامة التجارية أو الفئة",
    shopProducts: "تسوّق المنتجات",
    catalogEyebrow: "كتالوج Nexora",
    catalogTitle: "اعثر على قطعتك التالية.",
    catalogIntro: "ابحث في أسماء المنتجات وأوصافها وعلاماتها التجارية وفئاتها، أو برمز SKU محدد. تبقى عوامل التصفية في الرابط لتتمكن من العودة إليها أو مشاركتها.",
    allCategories: "كل الفئات",
    sortProducts: "ترتيب المنتجات",
    sortNewest: "الأحدث",
    sortPriceLow: "السعر: من الأقل إلى الأعلى",
    sortPriceHigh: "السعر: من الأعلى إلى الأقل",
    apply: "تطبيق",
    resultsFor: "نتائج البحث عن",
    allProducts: "كل المنتجات",
    searching: "جارٍ البحث…",
    productsFoundZero: "لم يتم العثور على منتجات",
    productsFoundOne: "تم العثور على منتج واحد",
    productsFoundTwo: "تم العثور على منتجين",
    productsFoundFew: "تم العثور على {count} منتجات",
    productsFoundMany: "تم العثور على {count} منتجًا",
    productsFoundOther: "تم العثور على {count} منتج",
    clearFilters: "مسح عوامل التصفية",
    searchLoadError: "حدث خطأ أثناء تحميل النتائج. نعرض آخر نتائج ناجحة؛ جرّب تعديل البحث مرة أخرى.",
    productResultPages: "صفحات نتائج المنتجات",
    previous: "السابق",
    next: "التالي",
    pageOf: "الصفحة {page} من {total}",
    productNotFound: "المنتج غير موجود",
    byBrand: "من {brand}",
    verifiedBeforeOrdering: "نتحقق قبل الطلب",
    verifiedBeforeOrderingText: "نتأكد من السعر والتوفر قبل تأكيد الطلب.",
    clearDeliveryHandoff: "تسليم بلا مفاجآت",
    clearDeliveryHandoffText: "يظهر الشحن والضريبة في سلتك قبل إتمام الدفع.",
    theObject: "القطعة",
    description: "الوصف",
    availableOptions: "الخيارات المتاحة",
    skuLabel: "SKU",
    sizeLabel: "المقاس",
    keepExploring: "واصل الاستكشاف",
    moreFromCategory: "المزيد من {category}",
    previously: "السعر السابق",
  },
} as const;

export const translations = {
  en: { ...baseTranslations.en, ...extraEn },
  ar: { ...baseTranslations.ar, ...extraAr },
} as const;

export { baseTranslations };

export function getTranslations(locale: Locale) {
  return translations[locale];
}

export type TranslationKey = keyof (typeof translations)["en"];

// Compile-time guarantee that the English and Arabic dictionaries expose
// exactly the same keys. Adding a key to only one of them fails typecheck.
type KeysInSync = [
  Exclude<TranslationKey, keyof (typeof translations)["ar"]>,
  Exclude<keyof (typeof translations)["ar"], TranslationKey>,
] extends [never, never]
  ? true
  : never;
export const translationKeysInSync: KeysInSync = true;

/** BCP-47 tags used with `Intl.*` for each supported locale. */
export const INTL_LOCALES: Record<Locale, string> = { en: "en-EG", ar: "ar-EG" };

export function getIntlLocale(locale: string | null | undefined): string {
  return INTL_LOCALES[getSafeLocale(locale)];
}

/** Replaces `{name}` placeholders. Unknown placeholders are left visible. */
export function formatMessage(
  template: string,
  values: Record<string, string | number>,
): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

type CountKey = "Zero" | "One" | "Two" | "Few" | "Many" | "Other";

/** CLDR plural category (zero/one/two/few/many/other) as a key suffix. */
export function pluralSuffix(locale: Locale, count: number): CountKey {
  const category = new Intl.PluralRules(getIntlLocale(locale)).select(count);
  return (category.charAt(0).toUpperCase() + category.slice(1)) as CountKey;
}

/** Message groups that define all six CLDR plural keys (`<base>Zero` ... `<base>Other`). */
export type PluralBase = "productsFound" | "productsCount" | "reviews" | "cartItemsReady" | "orderItems" | "unreadSupport" | "days" | "units" | "cartLabel";

export function formatCount(locale: Locale, base: PluralBase, count: number): string {
  const t = getTranslations(locale);
  const message = t[`${base}${pluralSuffix(locale, count)}` as const];
  return formatMessage(message, {
    count: new Intl.NumberFormat(getIntlLocale(locale)).format(count),
  });
}

export function formatProductsFound(locale: Locale, count: number): string {
  return formatCount(locale, "productsFound", count);
}

// ---------------------------------------------------------------------------
// Localizing messages produced by server code (Server Actions, Zod schemas).
//
// Server logic and its tests keep emitting their canonical English strings.
// At the display boundary we look the message up in the English dictionary
// (exact match, or a `{placeholder}` template match) and render the Arabic
// counterpart. Unknown messages pass through unchanged, so nothing is lost.
// tests/i18n.test.ts guards that every server message literal is registered.
// ---------------------------------------------------------------------------
type Template = { regex: RegExp; names: string[]; key: TranslationKey };
let exactIndex: Map<string, TranslationKey> | null = null;
let templateIndex: Template[] | null = null;

function buildIndexes() {
  exactIndex = new Map();
  templateIndex = [];
  for (const [key, value] of Object.entries(translations.en) as [TranslationKey, string][]) {
    if (/\{\w+\}/.test(value)) {
      const names: string[] = [];
      const source = value
        .split(/(\{\w+\})/)
        .map((part) => {
          const m = /^\{(\w+)\}$/.exec(part);
          if (m) {
            names.push(m[1]);
            return "(.+?)";
          }
          return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        })
        .join("");
      templateIndex.push({ regex: new RegExp(`^${source}$`), names, key });
    } else if (!exactIndex.has(value)) {
      exactIndex.set(value, key);
    }
  }
}

function localizeOne(locale: Locale, message: string, depth: number): string {
  const exact = exactIndex!.get(message);
  if (exact) return translations[locale][exact];
  for (const { regex, names, key } of templateIndex!) {
    const match = regex.exec(message);
    if (match) {
      const values: Record<string, string> = {};
      names.forEach((name, i) => {
        const raw = match[i + 1];
        // A captured value may itself be a list of known sentences (e.g. several
        // price-change notices); localize each sentence, leave anything else as is.
        values[name] = depth < 2 && raw.includes(". ") ? raw.split(/(?<=\.) /).map((part) => localizeOne(locale, part, depth + 1)).join(" ") : raw;
      });
      return formatMessage(translations[locale][key], values);
    }
  }
  return message;
}

export function localizeMessage(locale: Locale, message: string | null | undefined): string {
  if (!message) return "";
  if (locale === "en") return message;
  if (!exactIndex || !templateIndex) buildIndexes();
  return localizeOne(locale, message, 0);
}
