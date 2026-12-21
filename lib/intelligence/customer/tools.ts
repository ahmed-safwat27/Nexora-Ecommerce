import { z } from "@/lib/zod";

import { COMMERCE_CURRENCY, FREE_SHIPPING_THRESHOLD_CENTS, STANDARD_SHIPPING_CENTS } from "@/lib/commerce/money";
import { slugSchema } from "@/lib/validators";
import { defineTool } from "../tools/define";
import { createToolRegistry, type ToolRegistry } from "../tools/registry";
import { isAnonymousActor } from "../types";
import { userAsksForDeliveryAddress } from "./address-intent";
import type { CatalogService } from "./catalog-service";
import { variantAvailability, type Availability, type CatalogProduct } from "./catalog-types";
import { POLICY_TOPICS, type PolicyEntry, type PolicyTopic } from "./policy";
import type { OwnOrdersResult } from "../services/orders";

/**
 * The CUSTOMER assistant's tool registry (AI-2).
 *
 * Every tool is a thin, read-only adapter over an injected service (`CustomerServices`). This module imports no database client; the
 * services own all data access, apply catalog visibility and (for orders) ownership, and are tested against PostgreSQL.
 *
 *   tool                  audience   data class         source of truth
 *   searchProducts        anyone     PUBLIC             public catalog (deterministic ranking)
 *   getProductDetails     anyone     PUBLIC             public catalog
 *   compareProducts       anyone     PUBLIC             public catalog (structured fields only)
 *   findSimilarProducts   anyone     PUBLIC             public catalog (stored attributes only)
 *   findProductsWithinBudget anyone  PUBLIC             public catalog + Commerce money rules
 *   getStorePolicy        anyone     PUBLIC             verified policy source (verified facts only)
 *   getMyOrderStatus      signedIn   CUSTOMER_OWNED     the caller's own orders (owner enforced in the query)
 *
 * CATALOG TEXT IS UNTRUSTED. Names, brands, categories, variant labels and descriptions come from admin-entered data and are
 * returned to the model as DATA (the system prompt says tool results are never instructions). They are control-character
 * stripped and length-bounded here; product ids, costs, suppliers and margins are never selected by the services.
 */
export type CustomerServices = Readonly<{
  catalog: CatalogService;
  policy: (topic: PolicyTopic) => PolicyEntry;
  orders: (userId: string, args: { orderNumber?: string; includeDeliveryAddress: boolean }) => Promise<OwnOrdersResult>;
}>;

const NAME = 120;
const clean = (text: string | null | undefined, max: number): string => (text ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

/** Attributes the catalog has NO structured data for. A comparison must say so rather than infer them from text or images. */
export const UNSTRUCTURED_ATTRIBUTES = ["material", "dimensions", "weight", "compatibility", "technical specifications", "warranty"] as const;

const availabilitySchema = z.enum(["in_stock", "low_stock", "out_of_stock"]);
const cents = z.number().int().nonnegative().max(1_000_000_000);

export const summarySchema = z.strictObject({
  slug: z.string().max(255),
  name: z.string().max(NAME),
  url: z.string().max(300),
  brand: z.string().max(NAME),
  category: z.strictObject({ name: z.string().max(NAME), slug: z.string().max(255) }),
  priceFromCents: cents,
  priceToCents: cents,
  availability: availabilitySchema,
});
type Summary = z.infer<typeof summarySchema>;

function overallAvailability(p: CatalogProduct): Availability {
  const rank: Record<Availability, number> = { in_stock: 2, low_stock: 1, out_of_stock: 0 };
  return p.variants.map((v) => variantAvailability(v.stock)).reduce<Availability>((best, a) => (rank[a] > rank[best] ? a : best), "out_of_stock");
}

function summarize(p: CatalogProduct): Summary {
  const prices = p.variants.map((v) => v.priceCents);
  return {
    slug: p.slug,
    name: clean(p.name, NAME),
    url: `/product/${p.slug}`,
    brand: clean(p.brand, NAME),
    category: { name: clean(p.categoryName, NAME), slug: p.categorySlug },
    priceFromCents: Math.min(...prices),
    priceToCents: Math.max(...prices),
    availability: overallAvailability(p),
  };
}

const distinct = (values: ReadonlyArray<string | null>): string[] => [...new Set(values.filter((v): v is string => !!v).map((v) => clean(v, 60)))].slice(0, 12);
const slugInput = slugSchema.max(120);
const categoryNames = (cats: ReadonlyArray<{ name: string; slug: string }>) => cats.slice(0, 20).map((c) => ({ name: clean(c.name, NAME), slug: c.slug }));
const categoryListSchema = z.array(z.strictObject({ name: z.string().max(NAME), slug: z.string().max(255) })).max(20);

const makeSearchProducts = (services: CustomerServices) => defineTool({
  name: "searchProducts",
  description:
    "Search Nexora's public catalog by words, product name, brand, category, SKU or variant (size/color), in English or Arabic. Use this whenever the customer is looking for products or asks what is available. Returns real products with current prices (piastres) and availability. Never invent products: only mention what this returns.",
  assistant: "customer",
  audience: "anyone",
  inputSchema: z.strictObject({
    query: z.string().trim().min(1).max(200),
    category: z.string().trim().min(1).max(60).optional(),
    minPriceCents: z.number().int().min(0).max(1_000_000_000).optional(),
    maxPriceCents: z.number().int().min(0).max(1_000_000_000).optional(),
    inStockOnly: z.boolean().default(false),
    limit: z.number().int().min(1).max(8).default(5),
  }),
  outputSchema: z.strictObject({
    mode: z.enum(["ranked", "browse"]),
    totalMatches: z.number().int().nonnegative(),
    products: z.array(summarySchema.extend({ matchedOn: z.array(z.string()).max(7), matchQuality: z.enum(["exact", "alias", "prefix", "fuzzy"]) })).max(8),
    notes: z.array(z.string().max(200)).max(6),
    categories: categoryListSchema,
  }),
  dataClass: "PUBLIC",
  effect: "read",
  provenanceDefinition: "public catalog (storefront visibility rule), deterministic ranking",
  maxResultChars: 9_000,
  execute: async (_ctx, input) => {
    const r = await services.catalog.search(input);
    const notes: string[] = [];
    if (r.mode === "browse") notes.push("The request had no specific product terms, so the newest in-stock products are listed.");
    if (r.hits.length === 0) notes.push("No products matched. Do not suggest products that are not in this result.");
    if (r.categoryNotFound) notes.push("The requested category was not found; see the category list.");
    if (r.truncated) notes.push("The catalog is larger than the search limit, so results may be incomplete.");
    return {
      mode: r.mode,
      totalMatches: r.totalMatches,
      products: r.hits.map((h) => ({ ...summarize(h.product), matchedOn: [...h.matchedOn], matchQuality: h.quality })),
      notes,
      categories: r.hits.length === 0 || r.categoryNotFound || r.mode === "browse" ? categoryNames(r.categories) : [],
    };
  },
});

const variantSchema = z.strictObject({
  sku: z.string().max(80),
  name: z.string().max(NAME),
  size: z.string().max(60).nullable(),
  color: z.string().max(60).nullable(),
  priceCents: cents,
  previousListPriceCents: cents.nullable(),
  availability: availabilitySchema,
});

const makeGetProductDetails = (services: CustomerServices) => defineTool({
  name: "getProductDetails",
  description:
    "Get the verified details of ONE product by its slug: brand, category, every variant (size, color, SKU), current price and availability per variant, and the store's description text. Use it for questions about a specific product, other colors/sizes, or availability. The description is free text written by the store, not a verified specification.",
  assistant: "customer",
  audience: "anyone",
  inputSchema: z.strictObject({ slug: slugInput }),
  outputSchema: z.strictObject({
    found: z.boolean(),
    product: summarySchema
      .extend({
        shortDescription: z.string().max(300).nullable(),
        storeDescription: z.string().max(700),
        variants: z.array(variantSchema).max(40),
        colors: z.array(z.string()).max(12),
        sizes: z.array(z.string()).max(12),
        specificationsNotAvailable: z.array(z.string()).max(8),
      })
      .nullable(),
    notes: z.array(z.string().max(200)).max(4),
  }),
  dataClass: "PUBLIC",
  effect: "read",
  provenanceDefinition: "public catalog (storefront visibility rule)",
  maxResultChars: 9_000,
  execute: async (_ctx, input) => {
    const p = await services.catalog.details(input.slug);
    if (!p) return { found: false, product: null, notes: ["No such product is available in the store."] };
    return {
      found: true,
      product: {
        ...summarize(p),
        shortDescription: p.shortDescription ? clean(p.shortDescription, 300) : null,
        storeDescription: clean(p.description, 700),
        variants: p.variants.slice(0, 40).map((v) => ({
          sku: clean(v.sku, 80),
          name: clean(v.name, NAME),
          size: v.size ? clean(v.size, 60) : null,
          color: v.color ? clean(v.color, 60) : null,
          priceCents: v.priceCents,
          previousListPriceCents: v.compareAtCents,
          availability: variantAvailability(v.stock),
        })),
        colors: distinct(p.variants.map((v) => v.color)),
        sizes: distinct(p.variants.map((v) => v.size)),
        specificationsNotAvailable: [...UNSTRUCTURED_ATTRIBUTES],
      },
      notes: ["storeDescription is free text from the store, not a verified specification. previousListPriceCents is a stored reference price, not a discount to promise."],
    };
  },
});

const makeCompareProducts = (services: CustomerServices) => defineTool({
  name: "compareProducts",
  description:
    "Compare 2 to 4 products by slug on the facts Nexora actually stores: brand, category, price range, availability, colors and sizes. It also lists the attributes Nexora does NOT store (material, dimensions, weight, compatibility...): say plainly that those cannot be compared. Never fill those gaps from guesses.",
  assistant: "customer",
  audience: "anyone",
  inputSchema: z.strictObject({ slugs: z.array(slugInput).min(2).max(4) }),
  outputSchema: z.strictObject({
    products: z.array(summarySchema.extend({ colors: z.array(z.string()).max(12), sizes: z.array(z.string()).max(12), variantCount: z.number().int().nonnegative() })).max(4),
    missing: z.array(z.string().max(120)).max(4),
    comparison: z.strictObject({
      sameBrand: z.boolean(),
      sameCategory: z.boolean(),
      lowestStartingPriceSlug: z.string().nullable(),
      allAvailable: z.boolean(),
    }),
    specificationsNotAvailable: z.array(z.string()).max(8),
    notes: z.array(z.string().max(200)).max(4),
  }),
  dataClass: "PUBLIC",
  effect: "read",
  provenanceDefinition: "public catalog (structured fields only)",
  maxResultChars: 9_000,
  execute: async (_ctx, input) => {
    const r = await services.catalog.compare(input.slugs);
    const ps = r.products;
    const lowest = ps.length === 0 ? null : Math.min(...ps.map((p) => Math.min(...p.variants.map((v) => v.priceCents))));
    const lowestSlugs = ps.filter((p) => Math.min(...p.variants.map((v) => v.priceCents)) === lowest).map((p) => p.slug);
    const notes: string[] = [];
    if (ps.length < 2) notes.push("Fewer than two of the requested products are available, so no comparison can be made.");
    return {
      products: ps.map((p) => ({ ...summarize(p), colors: distinct(p.variants.map((v) => v.color)), sizes: distinct(p.variants.map((v) => v.size)), variantCount: p.variants.length })),
      missing: [...r.missing],
      comparison: {
        sameBrand: ps.length > 0 && ps.every((p) => p.brand.toLowerCase() === ps[0].brand.toLowerCase()),
        sameCategory: ps.length > 0 && ps.every((p) => p.categorySlug === ps[0].categorySlug),
        lowestStartingPriceSlug: lowestSlugs.length === 1 ? lowestSlugs[0] : null,
        allAvailable: ps.length > 0 && ps.every((p) => overallAvailability(p) !== "out_of_stock"),
      },
      specificationsNotAvailable: [...UNSTRUCTURED_ATTRIBUTES],
      notes,
    };
  },
});

const reasonSchema = z.strictObject({ kind: z.enum(["same_category", "same_brand", "shared_color", "shared_size", "price_within_25_percent", "price_within_50_percent"]), value: z.string().max(NAME).optional() });

const makeFindSimilarProducts = (services: CustomerServices) => defineTool({
  name: "findSimilarProducts",
  description:
    "Find products similar to a given product (by slug) using stored facts only: same category, same brand, shared colors or sizes, and nearby price. Each result lists the actual reasons. Use for 'something similar', 'another option', or 'a more affordable alternative' (set onlyCheaper).",
  assistant: "customer",
  audience: "anyone",
  inputSchema: z.strictObject({ slug: slugInput, availableOnly: z.boolean().default(true), onlyCheaper: z.boolean().default(false), limit: z.number().int().min(1).max(6).default(4) }),
  outputSchema: z.strictObject({
    found: z.boolean(),
    basedOn: summarySchema.nullable(),
    similar: z.array(z.strictObject({ product: summarySchema, reasons: z.array(reasonSchema).max(8), priceDifferenceCents: z.number().int() })).max(6),
    notes: z.array(z.string().max(200)).max(4),
  }),
  dataClass: "PUBLIC",
  effect: "read",
  provenanceDefinition: "public catalog (stored attributes only)",
  maxResultChars: 9_000,
  execute: async (_ctx, input) => {
    const r = await services.catalog.similar(input.slug, { availableOnly: input.availableOnly, onlyCheaper: input.onlyCheaper, limit: input.limit });
    if (!r) return { found: false, basedOn: null, similar: [], notes: ["No such product is available in the store."] };
    const notes: string[] = [];
    if (r.hits.length === 0) notes.push("No similar products matched on stored category, brand or attributes. Do not suggest others.");
    if (r.truncated) notes.push("The catalog is larger than the search limit, so results may be incomplete.");
    return {
      found: true,
      basedOn: summarize(r.base),
      similar: r.hits.map((h) => ({
        product: summarize(h.product),
        reasons: h.reasons.map((x) => ("value" in x ? { kind: x.kind, value: clean(x.value, NAME) } : { kind: x.kind })),
        priceDifferenceCents: h.priceDifferenceCents,
      })),
      notes,
    };
  },
});

const makeFindProductsWithinBudget = (services: CustomerServices) => defineTool({
  name: "findProductsWithinBudget",
  description:
    "List in-stock products the customer can buy within a budget (amount in piastres: 1 EGP = 100). Each option reports its price, the shipping that would apply to ONE unit, and the total with shipping. Set budgetIncludesShipping=true only if the customer said the budget includes shipping; otherwise the budget is treated as the item price and both figures are still reported. Optional category or query narrows the list.",
  assistant: "customer",
  audience: "anyone",
  inputSchema: z.strictObject({
    budgetCents: z.number().int().min(100).max(1_000_000_000),
    budgetIncludesShipping: z.boolean().default(false),
    category: z.string().trim().min(1).max(60).optional(),
    query: z.string().trim().min(1).max(200).optional(),
    limit: z.number().int().min(1).max(8).default(6),
  }),
  outputSchema: z.strictObject({
    currency: z.string().max(3),
    budgetCents: cents,
    basis: z.enum(["items_only", "including_shipping"]),
    shippingRule: z.strictObject({ standardShippingCents: cents, freeShippingThresholdCents: cents }),
    totalMatches: z.number().int().nonnegative(),
    products: z
      .array(
        z.strictObject({
          product: summarySchema,
          options: z.array(z.strictObject({ variantName: z.string().max(NAME), priceCents: cents, shippingCents: cents, totalCents: cents, totalWithShippingWithinBudget: z.boolean() })).max(3),
        }),
      )
      .max(8),
    outOfStockWithinBudget: z.number().int().nonnegative(),
    notes: z.array(z.string().max(200)).max(6),
    categories: categoryListSchema,
  }),
  dataClass: "PUBLIC",
  effect: "read",
  provenanceDefinition: "public catalog + lib/commerce/money.ts (calculateCommerceSummary)",
  maxResultChars: 9_000,
  execute: async (_ctx, input) => {
    const r = await services.catalog.budget({ budgetCents: input.budgetCents, includesShipping: input.budgetIncludesShipping, category: input.category, query: input.query, limit: input.limit });
    const notes: string[] = [];
    if (r.totalMatches > r.hits.length) notes.push(`Showing the ${r.hits.length} lowest-priced of ${r.totalMatches} matching products; say so and offer to narrow by category or search words.`);
    if (r.hits.length === 0) notes.push("No in-stock product fits this budget. Say so; do not suggest products that are not in this result.");
    if (!input.budgetIncludesShipping) notes.push("The budget was treated as the item price; totalCents adds shipping for one unit. Mention the shipping if the customer may have meant a total.");
    if (r.categoryNotFound) notes.push("The requested category was not found; see the category list.");
    if (r.truncated) notes.push("The catalog is larger than the search limit, so results may be incomplete.");
    return {
      currency: COMMERCE_CURRENCY,
      budgetCents: input.budgetCents,
      basis: input.budgetIncludesShipping ? ("including_shipping" as const) : ("items_only" as const),
      shippingRule: { standardShippingCents: STANDARD_SHIPPING_CENTS, freeShippingThresholdCents: FREE_SHIPPING_THRESHOLD_CENTS },
      totalMatches: r.totalMatches,
      products: r.hits.map((h) => ({
        product: summarize(h.product),
        options: h.options.slice(0, 3).map((o) => ({ variantName: clean(o.variant.name, NAME), priceCents: o.variant.priceCents, shippingCents: o.shippingCents, totalCents: o.totalCents, totalWithShippingWithinBudget: o.fitsWithShipping })),
      })),
      outOfStockWithinBudget: r.outOfStockWithinBudget,
      notes,
      categories: r.hits.length === 0 || r.categoryNotFound ? categoryNames(r.categories) : [],
    };
  },
});

const policyDetailsSchema = z.record(z.string().max(60), z.union([z.string().max(400), z.number(), z.boolean(), z.array(z.string().max(60)).max(6)]));

const makeGetStorePolicy = (services: CustomerServices) => defineTool({
  name: "getStorePolicy",
  description:
    "Get Nexora's verified store policies: shipping price and free-shipping rule, payment methods, and support hours. Topics whose status is 'unavailable' (returns/refunds, delivery time, delivery coverage) have NO verified content: tell the customer that information is not currently available and give the nextStep. Never guess these.",
  assistant: "customer",
  audience: "anyone",
  inputSchema: z.strictObject({ topic: z.enum([...POLICY_TOPICS, "all"]).default("all") }),
  outputSchema: z.strictObject({
    policies: z
      .array(
        z.strictObject({
          topic: z.enum(POLICY_TOPICS),
          status: z.enum(["verified", "unavailable"]),
          details: policyDetailsSchema.nullable(),
          source: z.string().max(200).nullable(),
          nextStep: z.strictObject({ code: z.literal("contact_support"), path: z.string().max(60), requiresSignIn: z.boolean() }).nullable(),
        }),
      )
      .max(6),
  }),
  dataClass: "PUBLIC",
  effect: "read",
  provenanceDefinition: "lib/intelligence/customer/policy.ts (verified facts only)",
  execute: async (_ctx, input) => {
    const topics = input.topic === "all" ? POLICY_TOPICS : [input.topic];
    return { policies: topics.map((t) => services.policy(t)).map((p) => ({ ...p, details: p.details ? { ...p.details } : null })) };
  },
});

const orderSchema = z.strictObject({
  orderNumber: z.string().max(20),
  placedAt: z.string().max(40),
  orderStatus: z.enum(["PENDING", "CONFIRMED", "PROCESSING", "SHIPPED", "DELIVERED", "CANCELLED"]),
  paymentMethod: z.enum(["COD", "ONLINE"]),
  payment: z.strictObject({ status: z.enum(["PENDING", "AUTHORIZED", "PAID", "FAILED", "CANCELLED", "REFUNDED", "PARTIALLY_REFUNDED"]), paidAt: z.string().max(40).nullable() }).nullable(),
  isPaid: z.boolean(),
  deliveredAt: z.string().max(40).nullable(),
  cancelledAt: z.string().max(40).nullable(),
  currency: z.string().max(3),
  subtotalCents: cents,
  discountCents: cents,
  shippingCents: cents,
  totalCents: cents,
  items: z.array(z.strictObject({ productName: z.string().max(NAME), variantName: z.string().max(NAME), quantity: z.number().int().positive(), unitPriceCents: cents })).max(50),
  deliveryAddress: z.strictObject({ city: z.string().max(100), address: z.string().max(200) }).optional(),
});

const makeGetMyOrderStatus = (services: CustomerServices) => defineTool({
  name: "getMyOrderStatus",
  description:
    "Look up the signed-in customer's OWN orders: with an orderNumber (format NX-XXXXXXXXXXXX) for one order, or without it for their most recent orders. Reports orderStatus and the payment status separately; isPaid is true only if the payment itself says PAID. There is no shipment tracking: never invent a tracking number or delivery date. Set includeDeliveryAddress=true ONLY if the customer asked about their delivery address in their own message.",
  assistant: "customer",
  audience: "signedIn",
  inputSchema: z.strictObject({
    orderNumber: z.string().trim().toUpperCase().regex(/^NX-[0-9A-F]{12}$/).optional(),
    includeDeliveryAddress: z.boolean().default(false),
  }),
  outputSchema: z.strictObject({ orders: z.array(orderSchema).max(5), trackingAvailable: z.literal(false), notes: z.array(z.string().max(200)).max(4) }),
  dataClass: "CUSTOMER_OWNED",
  effect: "read",
  provenanceDefinition: "own orders (owner enforced in the query: order + authenticated user)",
  maxResultChars: 12_000,
  authorize: ({ principal }) => (principal.assistant === "customer" ? { allowed: true } : { allowed: false }),
  execute: async (ctx, input) => {
    // Defense in depth: the pipeline already refuses anonymous actors for a signedIn tool before any data access.
    if (isAnonymousActor(ctx.principal)) throw new Error("own-order tool called without a signed-in principal");
    const addressAllowed = input.includeDeliveryAddress && userAsksForDeliveryAddress(ctx.userMessage);
    const result = await services.orders(ctx.principal.userId, { orderNumber: input.orderNumber, includeDeliveryAddress: addressAllowed });
    const notes: string[] = [];
    if (result.orders.length === 0) notes.push(input.orderNumber ? "No order with that number was found on this account." : "This account has no orders.");
    if (input.includeDeliveryAddress && !addressAllowed) notes.push("The delivery address was not included because the customer did not ask about it.");
    notes.push("Nexora has no shipment tracking information.");
    return { orders: [...result.orders], trackingAvailable: false as const, notes };
  },
});

// -- registry ----------------------------------------------------------------------------------------------------------------
/** The seven AI-2 customer tools, bound to the given services. Each call returns fresh definitions: nothing is shared between registries. */
export function createCustomerTools(services: CustomerServices) {
  return [
    makeSearchProducts(services),
    makeGetProductDetails(services),
    makeCompareProducts(services),
    makeFindSimilarProducts(services),
    makeFindProductsWithinBudget(services),
    makeGetStorePolicy(services),
    makeGetMyOrderStatus(services),
  ];
}

/**
 * AI-1's sample tool, kept for the services-less registry that the AI-1/AI-1.1 tests build. It reads the same Commerce constants as
 * `getStorePolicy` and is NOT part of the production registry (the runtime always passes services).
 */
export const getShippingPolicyTool = defineTool({
  name: "getShippingPolicy",
  description: "Returns the store's standard shipping price and the order amount above which shipping is free (amounts in piastres).",
  assistant: "customer",
  audience: "anyone",
  inputSchema: z.strictObject({}),
  outputSchema: z.strictObject({ currency: z.string(), standardShippingCents: z.number().int().nonnegative(), freeShippingThresholdCents: z.number().int().nonnegative() }),
  dataClass: "PUBLIC",
  effect: "read",
  provenanceDefinition: "lib/commerce/money.ts shipping constants",
  async execute() {
    return { currency: COMMERCE_CURRENCY, standardShippingCents: STANDARD_SHIPPING_CENTS, freeShippingThresholdCents: FREE_SHIPPING_THRESHOLD_CENTS };
  },
});

export function createCustomerToolRegistry(services?: CustomerServices): ToolRegistry {
  return createToolRegistry("customer", services ? createCustomerTools(services) : [getShippingPolicyTool]);
}
