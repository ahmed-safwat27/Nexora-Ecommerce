import type { AssistantKind, ChatLocale } from "./types";

/**
 * Strings of the minimal Intelligence chat surface. Kept in this module (not in `lib/i18n-dictionaries`) so Track B
 * does not edit files that Commerce phases also change; AI-2 may move them when the real UI is built.
 */
export type ChatStrings = Readonly<{
  title: Record<AssistantKind, string>;
  previewNotice: string;
  fakeProviderNotice: string;
  placeholder: string;
  send: string;
  sending: string;
  newConversation: string;
  deleteConversation: string;
  you: string;
  assistant: string;
  empty: string;
  errors: Readonly<Record<string, string>>;
}>;

const en: ChatStrings = {
  title: { customer: "Shopping assistant (preview)", admin: "Admin assistant (preview)" },
  previewNotice: "Foundation preview. This is not a finished feature and answers are limited.",
  fakeProviderNotice: "Responses come from a deterministic test provider, not a language model.",
  placeholder: "Type a message",
  send: "Send",
  sending: "Sending…",
  newConversation: "New conversation",
  deleteConversation: "Delete conversation",
  you: "You",
  assistant: "Assistant",
  empty: "No messages yet.",
  errors: {
    rate_limited: "Too many requests. Please wait a moment and try again.",
    quota_exceeded: "The daily limit for the assistant has been reached.",
    not_found: "That conversation is no longer available.",
    conversation_full: "This conversation is full. Start a new one.",
    provider_timeout: "The assistant took too long to answer. Please try again.",
    provider_unavailable: "The assistant is temporarily unavailable.",
    provider_error: "The assistant could not answer.",
    empty_response: "The assistant returned no answer.",
    tool_loop_exceeded: "The assistant could not finish the request.",
    invalid_request: "That message could not be sent.",
    unauthenticated: "Please sign in again.",
    forbidden: "You do not have access to this assistant.",
    forbidden_origin: "The request was blocked.",
    internal: "Something went wrong.",
  },
};

const ar: ChatStrings = {
  title: { customer: "مساعد التسوق (نسخة تجريبية)", admin: "مساعد الإدارة (نسخة تجريبية)" },
  previewNotice: "نسخة تجريبية للأساس التقني. هذه ليست ميزة مكتملة والإجابات محدودة.",
  fakeProviderNotice: "الردود تأتي من مزوّد اختبار ثابت وليس من نموذج لغوي.",
  placeholder: "اكتب رسالة",
  send: "إرسال",
  sending: "جارٍ الإرسال…",
  newConversation: "محادثة جديدة",
  deleteConversation: "حذف المحادثة",
  you: "أنت",
  assistant: "المساعد",
  empty: "لا توجد رسائل بعد.",
  errors: {
    rate_limited: "طلبات كثيرة. يرجى الانتظار قليلًا ثم المحاولة مرة أخرى.",
    quota_exceeded: "تم بلوغ الحد اليومي للمساعد.",
    not_found: "هذه المحادثة لم تعد متاحة.",
    conversation_full: "هذه المحادثة ممتلئة. ابدأ محادثة جديدة.",
    provider_timeout: "استغرق المساعد وقتًا طويلًا في الرد. يرجى المحاولة مرة أخرى.",
    provider_unavailable: "المساعد غير متاح مؤقتًا.",
    provider_error: "تعذّر على المساعد الرد.",
    empty_response: "لم يُرجع المساعد أي إجابة.",
    tool_loop_exceeded: "تعذّر على المساعد إكمال الطلب.",
    invalid_request: "تعذّر إرسال هذه الرسالة.",
    unauthenticated: "يرجى تسجيل الدخول مرة أخرى.",
    forbidden: "ليست لديك صلاحية الوصول إلى هذا المساعد.",
    forbidden_origin: "تم حظر الطلب.",
    internal: "حدث خطأ ما.",
  },
};

export const CHAT_STRINGS: Readonly<Record<ChatLocale, ChatStrings>> = { en, ar };

/**
 * AI-2 Customer AI strings (English and Arabic). Same module as the AI-1 strings, so Track B still edits no shared dictionary file.
 * Nothing here states a business fact (no prices, periods or policies): those only ever come from the server.
 */
export type CustomerStrings = Readonly<{
  title: string;
  intro: string;
  previewNotice: string;
  fakeProviderNotice: string;
  anonymousNotice: string;
  signInForOrders: string;
  signIn: string;
  placeholder: string;
  send: string;
  sending: string;
  thinking: string;
  eraseChat: string;
  newChat: string;
  deleteChat: string;
  loadingHistory: string;
  you: string;
  assistant: string;
  empty: string;
  contextLabel: string;
  clearContext: string;
  productsHeading: string;
  priceFrom: string;
  openProduct: string;
  availability: Readonly<Record<"in_stock" | "low_stock" | "out_of_stock", string>>;
  currency: string;
  starters: readonly string[];
  errors: Readonly<Record<string, string>>;
}>;

const baseErrors = (e: Readonly<Record<string, string>>) => e;

const customerEn: CustomerStrings = {
  title: "Shopping assistant (preview)",
  intro: "Ask about products, prices, availability, shipping, or your own orders. Answers use Nexora's current catalog.",
  previewNotice: "Preview. Answers are limited to information Nexora has recorded; anything unavailable will be said plainly.",
  fakeProviderNotice: "Responses come from a deterministic test provider, not a language model.",
  anonymousNotice: "You are not signed in. This chat is private to this browser and is deleted after 24 hours.",
  signInForOrders: "Sign in to ask about your orders.",
  signIn: "Sign in",
  placeholder: "Ask about a product, a budget, or shipping",
  send: "Send",
  sending: "Sending…",
  thinking: "The assistant is answering…",
  eraseChat: "Erase this chat",
  newChat: "New chat",
  deleteChat: "Delete this chat",
  loadingHistory: "Loading your chat…",
  you: "You",
  assistant: "Assistant",
  empty: "No messages yet. Try one of these:",
  contextLabel: "Asking about",
  clearContext: "Stop asking about this page",
  productsHeading: "Products mentioned",
  priceFrom: "From",
  openProduct: "View product",
  availability: { in_stock: "In stock", low_stock: "Low stock", out_of_stock: "Out of stock" },
  currency: "EGP",
  starters: ["I have a budget of 1,000 EGP. What can I choose from?", "How much is shipping?", "Show me products similar to this one", "What is your return policy?"],
  errors: baseErrors({
    rate_limited: "Too many requests. Please wait a moment and try again.",
    quota_exceeded: "The daily limit for the assistant has been reached.",
    not_found: "That chat is no longer available. Start a new one.",
    conversation_full: "This chat is full. Start a new one.",
    provider_timeout: "The assistant took too long to answer. Please try again.",
    provider_unavailable: "The assistant is temporarily unavailable.",
    provider_error: "The assistant could not answer.",
    empty_response: "The assistant returned no answer.",
    tool_loop_exceeded: "The assistant could not finish the request.",
    invalid_request: "That message could not be sent.",
    unauthenticated: "Please sign in again.",
    forbidden: "You do not have access to this assistant.",
    forbidden_origin: "The request was blocked.",
    signed_in: "You are signed in. Use your account assistant instead.",
    history_unavailable: "Your earlier chat could not be loaded.",
    delete_failed: "The chat could not be deleted. Please try again.",
    internal: "Something went wrong.",
  }),
};

const customerAr: CustomerStrings = {
  title: "مساعد التسوق (نسخة تجريبية)",
  intro: "اسأل عن المنتجات والأسعار والتوفر والشحن أو عن طلباتك. الإجابات تعتمد على كتالوج نكسورا الحالي.",
  previewNotice: "نسخة تجريبية. الإجابات محصورة في المعلومات المسجّلة لدى نكسورا، وما لا يتوفر سيُقال صراحةً.",
  fakeProviderNotice: "الردود تأتي من مزوّد اختبار ثابت وليس من نموذج لغوي.",
  anonymousNotice: "أنت لم تسجّل الدخول. هذه المحادثة خاصة بهذا المتصفح وتُحذف بعد 24 ساعة.",
  signInForOrders: "سجّل الدخول للسؤال عن طلباتك.",
  signIn: "تسجيل الدخول",
  placeholder: "اسأل عن منتج أو ميزانية أو الشحن",
  send: "إرسال",
  sending: "جارٍ الإرسال…",
  thinking: "المساعد يجيب…",
  eraseChat: "مسح هذه المحادثة",
  newChat: "محادثة جديدة",
  deleteChat: "حذف هذه المحادثة",
  loadingHistory: "جارٍ تحميل المحادثة…",
  you: "أنت",
  assistant: "المساعد",
  empty: "لا توجد رسائل بعد. جرّب أحد هذه الأسئلة:",
  contextLabel: "تسأل عن",
  clearContext: "إيقاف السؤال عن هذه الصفحة",
  productsHeading: "المنتجات المذكورة",
  priceFrom: "ابتداءً من",
  openProduct: "عرض المنتج",
  availability: { in_stock: "متوفر", low_stock: "كمية محدودة", out_of_stock: "غير متوفر" },
  currency: "ج.م",
  starters: ["ميزانيتي ١٠٠٠ جنيه، ايه اللي أقدر أشتريه؟", "الشحن بكام؟", "عايز حاجة شبه المنتج ده", "ايه سياسة الاسترجاع؟"],
  errors: baseErrors({
    rate_limited: "طلبات كثيرة. يرجى الانتظار قليلًا ثم المحاولة مرة أخرى.",
    quota_exceeded: "تم بلوغ الحد اليومي للمساعد.",
    not_found: "هذه المحادثة لم تعد متاحة. ابدأ محادثة جديدة.",
    conversation_full: "هذه المحادثة ممتلئة. ابدأ محادثة جديدة.",
    provider_timeout: "استغرق المساعد وقتًا طويلًا في الرد. يرجى المحاولة مرة أخرى.",
    provider_unavailable: "المساعد غير متاح مؤقتًا.",
    provider_error: "تعذّر على المساعد الرد.",
    empty_response: "لم يُرجع المساعد أي إجابة.",
    tool_loop_exceeded: "تعذّر على المساعد إكمال الطلب.",
    invalid_request: "تعذّر إرسال هذه الرسالة.",
    unauthenticated: "يرجى تسجيل الدخول مرة أخرى.",
    forbidden: "ليست لديك صلاحية الوصول إلى هذا المساعد.",
    forbidden_origin: "تم حظر الطلب.",
    signed_in: "أنت مسجّل الدخول. استخدم مساعد حسابك بدلًا من ذلك.",
    history_unavailable: "تعذّر تحميل محادثتك السابقة.",
    delete_failed: "تعذّر حذف المحادثة. يرجى المحاولة مرة أخرى.",
    internal: "حدث خطأ ما.",
  }),
};

export const CUSTOMER_STRINGS: Readonly<Record<ChatLocale, CustomerStrings>> = { en: customerEn, ar: customerAr };
