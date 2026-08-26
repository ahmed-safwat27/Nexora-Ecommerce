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

export const translations = {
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
    heroBadge: "Nexora · Edition 01",
    heroTitle: "Ordinary objects.",
    heroTitleAccent: "Unmistakably yours.",
    heroText:
      "Clothing, carry pieces, and daily objects reframed through confident form and useful detail.",
    exploreAll: "Explore all objects",
    browseCategories: "Browse categories",
    featured: "Objects in focus",
    newest: "Newest objects",
    viewAll: "View all",
    shoppingCart: "Shopping cart",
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
    explore: "استكشف نكزورا",
    heroBadge: "نكزورا · الإصدار 01",
    heroTitle: "أشياء عادية.",
    heroTitleAccent: "مميزة بوضوح لك.",
    heroText:
      "ملابس، وأكياس يومية، وأشياء روتينية أعيد تصميمها بتفاصيل عملية وشكل واثق.",
    exploreAll: "استكشف كل الأشياء",
    browseCategories: "تصفح الفئات",
    featured: "الأشياء في التركيز",
    newest: "الأحدث",
    viewAll: "عرض الكل",
    shoppingCart: "سلة التسوق",
  },
} as const;

export function getTranslations(locale: Locale) {
  return translations[locale];
}
