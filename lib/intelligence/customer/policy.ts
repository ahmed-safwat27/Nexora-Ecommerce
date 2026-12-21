import { COMMERCE_CURRENCY, FREE_SHIPPING_THRESHOLD_CENTS, STANDARD_SHIPPING_CENTS } from "@/lib/commerce/money";
import { SUPPORT_AUTO_REPLY_HOURS } from "@/lib/support";

/**
 * The Customer AI's TRUSTED STORE-POLICY SOURCE.
 *
 * Rule: a topic is `verified` only if its content comes from authoritative project code or a value Nexora already shows customers.
 * Every verified topic names its source. Everything else is `unavailable`, and the assistant must say the information is not
 * currently available and point to the next step. Nothing here is a decision made on the owner's behalf; it is structured so the
 * owner's later decisions can be added as new verified entries (and new tests) without changing the tool.
 *
 * VERIFIED (re-checked against the AI-1.1 repository on 2026-12-15):
 *   shipping       lib/commerce/money.ts (the constants checkout itself uses), single STANDARD shipping method
 *   payment        COD always; online payment only when the deployment's payment provider is enabled (`paymobEnabled`, passed in)
 *   support_hours  lib/support.ts SUPPORT_AUTO_REPLY_HOURS, the canonical value shown on the Nexora support page and used by auto-replies
 * NOT VERIFIED (owner input required, see docs/customer-intelligence.md "Owner decisions"):
 *   returns / refunds, delivery time, delivery coverage.
 *   (Checkout limits the map pin to an Egypt bounding box. That is an input validation, not a statement of where Nexora delivers,
 *   so it is deliberately NOT presented as coverage.)
 */
export const POLICY_TOPICS = ["shipping", "payment", "returns", "delivery_time", "delivery_coverage", "support_hours"] as const;
export type PolicyTopic = (typeof POLICY_TOPICS)[number];

export type PolicyDetails = Readonly<Record<string, string | number | boolean | readonly string[]>>;

export type PolicyEntry = Readonly<{
  topic: PolicyTopic;
  status: "verified" | "unavailable";
  details: PolicyDetails | null;
  source: string | null;
  /** Present when the information is unavailable: the only next step Nexora actually offers. */
  nextStep: Readonly<{ code: "contact_support"; path: string; requiresSignIn: boolean }> | null;
}>;

const CONTACT_SUPPORT = { code: "contact_support", path: "/account/support", requiresSignIn: true } as const;

export function getStorePolicy(args: { paymobEnabled: boolean }, topic: PolicyTopic): PolicyEntry {
  switch (topic) {
    case "shipping":
      return {
        topic,
        status: "verified",
        source: "lib/commerce/money.ts (same constants checkout uses)",
        nextStep: null,
        details: {
          currency: COMMERCE_CURRENCY,
          shippingMethods: ["STANDARD"],
          standardShippingCents: STANDARD_SHIPPING_CENTS,
          freeShippingThresholdCents: FREE_SHIPPING_THRESHOLD_CENTS,
          freeShippingRule: "Shipping is free when the order subtotal (after any coupon discount) reaches the threshold; below it the standard shipping price applies.",
        },
      };
    case "payment":
      return {
        topic,
        status: "verified",
        source: "lib/payments (deployment payment provider) and checkout payment methods",
        nextStep: null,
        details: {
          cashOnDelivery: "available; the payment stays pending and is due when the order is delivered",
          onlinePayment: args.paymobEnabled ? "available through Paymob's hosted checkout; an online payment counts as paid only after Nexora receives a verified confirmation" : "not enabled at the moment",
        },
      };
    case "support_hours":
      return {
        topic,
        status: "verified",
        source: "lib/support.ts SUPPORT_AUTO_REPLY_HOURS (the hours shown on the Nexora support page)",
        nextStep: null,
        details: { hoursEn: SUPPORT_AUTO_REPLY_HOURS.en, hoursAr: SUPPORT_AUTO_REPLY_HOURS.ar, supportChannel: "In-account support messages (sign-in required)" },
      };
    case "returns":
    case "delivery_time":
    case "delivery_coverage":
      return { topic, status: "unavailable", details: null, source: null, nextStep: CONTACT_SUPPORT };
  }
}
