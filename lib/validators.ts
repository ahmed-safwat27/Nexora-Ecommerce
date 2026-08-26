import { z } from "zod";
import { ORDER_STATUSES, PAYMENT_STATUSES } from "@/lib/order-utils";

/* -------------------------------------------------------------------------- */
/* Slug                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Reused wherever a product slug shows up.
 * Keeping the rule in one place prevents different parts
 * of the application from validating slugs differently.
 */
export const slugSchema = z
  .string()
  .trim()
  .min(1, "Slug is required")
  .max(255, "Slug is too long")
  .regex(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    "Slug must be lowercase, alphanumeric, and hyphen-separated",
  );

/* -------------------------------------------------------------------------- */
/* Currency                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Currency values are represented as strings after crossing
 * the Server → Client boundary.
 *
 * Accepts:
 * - "0"
 * - "10"
 * - "10.5"
 * - "10.99"
 *
 * Rejects:
 * - "-10"
 * - "10.999"
 * - "10."
 * - ".99"
 * - "abc"
 */
export const currency = z
  .string()
  .regex(
    /^\d+(?:\.\d{1,2})?$/,
    "Price must be a valid non-negative amount with up to 2 decimal places",
  );

/* -------------------------------------------------------------------------- */
/* Product                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Canonical Product shape used by the UI layer.
 *
 * This intentionally does not reuse the generated Prisma model type.
 * Database values are converted to plain serializable values before
 * crossing the Server → Client Component boundary.
 */
export const productSchema = z.object({
  id: z.string(),

  name: z.string().trim().min(1, "Name is required"),

  slug: slugSchema,

  category: z.string().trim().min(1, "Category is required"),
  categorySlug: slugSchema,

  images: z
    .array(z.string().trim().min(1, "Image URL cannot be empty"))
    .min(1, "At least one image is required"),

  brand: z.string().trim().min(1, "Brand is required"),

  description: z.string().trim().min(1, "Description is required"),

  shortDescription: z.string().nullable(),

  status: z.enum(["DRAFT", "ACTIVE", "ARCHIVED"]),

  stock: z.number().int().nonnegative(),

  price: currency,

  rating: z.string(),

  numReviews: z.number().int().nonnegative(),

  isFeatured: z.boolean(),

  banner: z.string().nullable(),

  createdAt: z.coerce.date(),

  variants: z.array(z.object({
    id: z.string().uuid(),
    sku: z.string(),
    name: z.string(),
    size: z.string().nullable(),
    color: z.string().nullable(),
    price: currency,
    compareAtPrice: currency.nullable(),
    stock: z.number().int().nonnegative(),
    status: z.enum(["ACTIVE", "ARCHIVED"]),
    isDefault: z.boolean(),
  })).min(1),
});

export type Product = z.infer<typeof productSchema>;

/**
 * Parse and validate a single Product.
 */
export function parseProduct(data: unknown): Product {
  return productSchema.parse(data);
}

/**
 * Parse and validate multiple Products.
 */
export function parseProducts(data: unknown[]): Product[] {
  return data.map(parseProduct);
}

/**
 * Schema for creating a Product.
 *
 * Server-generated fields are omitted:
 * - id
 * - rating
 * - numReviews
 * - createdAt
 */
export const insertProductSchema = productSchema.omit({
  id: true,
  rating: true,
  numReviews: true,
  createdAt: true,
});

export type InsertProduct = z.infer<typeof insertProductSchema>;

/* -------------------------------------------------------------------------- */
/* Authentication                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Sign-in validation.
 *
 * Password is intentionally NOT trimmed because whitespace can
 * technically be part of a user's password.
 */
export const signInSchema = z.object({
  email: z.string().trim().email("Please enter a valid email address."),

  password: z.string().min(1, "Password is required."),
});

/**
 * Sign-up validation.
 */
export const signUpSchema = z
  .object({
    name: z.string().trim().min(1, "Name is required."),

    email: z.string().trim().email("Please enter a valid email address."),

    password: z
      .string()
      .min(8, "Password must be at least 8 characters long."),

    confirmPassword: z
      .string()
      .min(1, "Please confirm your password."),
  })
  .superRefine(({ password, confirmPassword }, ctx) => {
    if (password !== confirmPassword) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["confirmPassword"],
        message: "Passwords do not match.",
      });
    }
  });

/**
 * Convert a ZodError into a readable message.
 */
export function formatZodError(error: z.ZodError): string {
  return error.issues.map((issue) => issue.message).join(". ");
}

/* -------------------------------------------------------------------------- */
/* Cart                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Cart item.
 *
 * Product prices are serialized as strings when crossing the
 * Server → Client boundary.
 */
export const cartItemSchema = z.object({
  productId: z.string().min(1, "Product is required"),
  variantId: z.string().uuid("Variant is required"),
  sku: z.string().trim().min(1, "SKU is required"),
  variantName: z.string().trim().min(1, "Variant name is required"),

  name: z.string().trim().min(1, "Name is required"),

  slug: slugSchema,

  image: z.string().trim().min(1, "Image is required"),

  price: currency,

  quantity: z
    .number()
    .int()
    .positive("Quantity must be a positive integer"),
});

export type CartItem = z.infer<typeof cartItemSchema>;

/**
 * Validates the minimal client-provided payload for adding an item to the cart.
 * Product details are always loaded from the database on the server.
 */
export const addItemToCartSchema = z.object({
  productId: z.string().min(1, "Product is required"),
  variantId: z.string().uuid("Variant is required"),
  quantity: z.number().int().positive("Quantity must be a positive integer"),
});

/**
 * Validates a product ID used by cart item mutations.
 */
export const cartProductIdSchema = z.string().min(1, "Product is required");
export const cartVariantIdSchema = z.string().uuid("Variant is required");

/**
 * Validates a requested cart quantity update.
 */
export const updateCartItemSchema = z.object({
  variantId: cartVariantIdSchema,
  quantity: z.number().int().positive("Quantity must be a positive integer"),
});

/**
 * Client/session cart.
 *
 * An empty cart is valid, so we intentionally do NOT use `.min(1)`.
 */
export const cartSchema = z.object({
  items: z.array(cartItemSchema),
});

export type Cart = z.infer<typeof cartSchema>;

/**
 * Schema for creating/updating a persisted cart.
 */
export const insertCartItemSchema = z.object({
  items: z.array(cartItemSchema),

  itemsPrice: currency,

  totalPrice: currency,

  shippingPrice: currency,

  taxPrice: currency,

  sessionCartId: z
    .string()
    .trim()
    .min(1, "Session cart id is required"),

  userId: z.string().optional().nullable(),
});

/* -------------------------------------------------------------------------- */
/* Checkout                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Broad Egypt-market bounding box used to sanity-check optional map
 * coordinates captured during checkout. Intentionally generous (covers the
 * Western Desert through the Sinai and south past Aswan) rather than a tight
 * fit around populated areas, since the goal is only to catch obviously
 * wrong data (map misclicks, bad client input), not to reject legitimate
 * delivery addresses.
 */
export const EGYPT_LATITUDE_RANGE = { min: 21.5, max: 32 } as const;
export const EGYPT_LONGITUDE_RANGE = { min: 24.5, max: 37 } as const;

/**
 * Optional Google Maps location refinement captured during checkout.
 *
 * This is validated independently from the rest of the shipping address:
 * both latitude and longitude are required together, must fall within
 * global coordinate bounds AND the broad Egypt bounding box above. Callers
 * should treat a failed parse as "no location was selected" rather than a
 * blocking checkout error — see `lib/actions/order.actions.ts`.
 */
export const shippingLocationSchema = z
  .object({
    latitude: z.coerce
      .number()
      .min(-90, "Latitude must be between -90 and 90")
      .max(90, "Latitude must be between -90 and 90"),
    longitude: z.coerce
      .number()
      .min(-180, "Longitude must be between -180 and 180")
      .max(180, "Longitude must be between -180 and 180"),
    formattedAddress: z.string().trim().min(1).max(300).optional(),
    placeId: z.string().trim().min(1).max(300).optional(),
  })
  .superRefine((data, ctx) => {
    const withinEgypt =
      data.latitude >= EGYPT_LATITUDE_RANGE.min &&
      data.latitude <= EGYPT_LATITUDE_RANGE.max &&
      data.longitude >= EGYPT_LONGITUDE_RANGE.min &&
      data.longitude <= EGYPT_LONGITUDE_RANGE.max;

    if (!withinEgypt) {
      ctx.addIssue({
        code: "custom",
        path: ["latitude"],
        message: "Selected location must fall within Nexora's Egypt delivery area.",
      });
    }
  });

export type ShippingLocation = z.infer<typeof shippingLocationSchema>;

export const shippingAddressSchema = z.object({
  fullName: z.string().trim().min(2, "Full name is required").max(100),
  address: z.string().trim().min(5, "Street address is required").max(200),
  city: z.string().trim().min(2, "City is required").max(100),
  postalCode: z.string().trim().min(2, "Postal code is required").max(20),
  country: z.string().trim().min(2, "Country is required").max(100),
  phone: z.string().trim().min(8, "Phone number is required").max(20)
    .regex(/^\+?[0-9 ()-]+$/, "Enter a valid phone number").optional(),
  // Optional Google Maps refinement. Always absent on historical orders and
  // on addresses saved before Phase 4 — every field here is optional so
  // those records keep parsing successfully.
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  formattedAddress: z.string().trim().max(300).optional(),
  placeId: z.string().trim().max(300).optional(),
});

export type ShippingAddress = z.infer<typeof shippingAddressSchema>;

export const orderItemSchema = cartItemSchema;

export const orderIdSchema = z.string().uuid("Invalid order ID");

export const notificationIdSchema = z.string().uuid("Invalid notification ID");

export const checkoutSchema = shippingAddressSchema.extend({
  phone: z.string().trim().min(8, "Phone number is required").max(20).regex(/^\+?[0-9 ()-]+$/, "Enter a valid phone number"),
  paymentMethod: z.enum(["COD", "PAYMOB"]),
  shippingMethod: z.literal("STANDARD"),
  checkoutKey: z.string().uuid("Invalid checkout request"),
});

export const couponCodeSchema = z.string().trim().min(2).max(40)
  .regex(/^[A-Za-z0-9_-]+$/, "Coupon code contains unsupported characters")
  .transform((value) => value.toUpperCase());

export const profileSchema = shippingAddressSchema.extend({
  name: z.string().trim().min(2, "Name is required").max(100),
});

export type ProfileInput = z.infer<typeof profileSchema>;

/* -------------------------------------------------------------------------- */
/* Administration                                                             */
/* -------------------------------------------------------------------------- */

export const productIdSchema = z.string().uuid("Invalid product ID");

export const categoryIdSchema = z.string().uuid("Invalid category ID");
export const PRODUCT_STATUSES = ["DRAFT", "ACTIVE", "ARCHIVED"] as const;
export const VARIANT_STATUSES = ["ACTIVE", "ARCHIVED"] as const;
export const CATEGORY_STATUSES = ["ACTIVE", "ARCHIVED"] as const;

export const categorySchema = z.object({
  name: z.string().trim().min(2, "Category name is required").max(100),
  slug: slugSchema,
  description: z.string().trim().max(500).optional().default(""),
  status: z.enum(CATEGORY_STATUSES),
});

export const variantInputSchema = z.object({
  id: z.string().uuid().optional(),
  sku: z.string().trim().min(2, "SKU is required").max(64)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "SKU contains unsupported characters")
    .transform((value) => value.toUpperCase()),
  name: z.string().trim().min(1).max(100),
  size: z.string().trim().max(50).optional().transform((value) => value || undefined),
  color: z.string().trim().max(50).optional().transform((value) => value || undefined),
  price: currency,
  compareAtPrice: currency.optional().transform((value) => value || undefined),
  stock: z.coerce.number().int().nonnegative("Stock cannot be negative"),
  status: z.enum(VARIANT_STATUSES),
  isDefault: z.boolean(),
}).superRefine((variant, ctx) => {
  if (variant.compareAtPrice && Number(variant.compareAtPrice) <= Number(variant.price)) {
    ctx.addIssue({ code: "custom", path: ["compareAtPrice"], message: "Compare-at price must exceed price" });
  }
});

export const adminProductSchema = z.object({
  name: z.string().trim().min(2, "Product name is required").max(150),
  slug: slugSchema,
  categoryId: categoryIdSchema,
  brand: z.string().trim().min(2, "Brand is required").max(100),
  description: z.string().trim().min(10, "Description is too short").max(2000),
  shortDescription: z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value), z.string().trim().max(240).optional().transform((value) => value || undefined)),
  images: z.array(z.string().trim().min(1)).min(1, "At least one image is required").max(8),
  price: currency,
  compareAtPrice: currency.optional().transform((value) => value || undefined),
  status: z.enum(PRODUCT_STATUSES),
  variants: z.array(variantInputSchema).min(1, "At least one sellable variant is required").max(50),
  isFeatured: z.boolean(),
}).superRefine((product, ctx) => {
  const skus = product.variants.map((variant) => variant.sku);
  if (new Set(skus).size !== skus.length) {
    ctx.addIssue({ code: "custom", path: ["variants"], message: "Variant SKUs must be unique" });
  }
  if (product.variants.filter((variant) => variant.isDefault).length !== 1) {
    ctx.addIssue({ code: "custom", path: ["variants"], message: "Exactly one default variant is required" });
  }
  if (product.compareAtPrice && Number(product.compareAtPrice) <= Number(product.price)) {
    ctx.addIssue({ code: "custom", path: ["compareAtPrice"], message: "Compare-at price must exceed base price" });
  }
});

export type AdminProductInput = z.infer<typeof adminProductSchema>;

export const orderStatusSchema = z.enum(ORDER_STATUSES);
export const paymentStatusSchema = z.enum(PAYMENT_STATUSES);

export const inventoryAdjustmentSchema = z.object({
  variantId: z.string().uuid("Invalid variant ID"),
  adjustment: z.coerce.number().int().min(-100000).max(100000).refine((value) => value !== 0, "Adjustment cannot be zero"),
  reason: z.enum(["RESTOCK", "DAMAGE", "CORRECTION", "RETURN", "MANUAL_ADJUSTMENT"]),
  note: z.string().trim().max(240).optional().transform((value) => value || undefined),
});

const optionalDate = z.union([z.literal(""), z.coerce.date()]).optional().transform((value) => value || undefined);
export const adminCouponSchema = z.object({
  id: z.string().uuid().optional(),
  code: couponCodeSchema,
  type: z.enum(["PERCENTAGE", "FIXED"]),
  value: currency,
  minimumSubtotal: currency,
  startsAt: optionalDate,
  expiresAt: optionalDate,
  usageLimit: z.union([z.literal(""), z.coerce.number().int().positive()]).optional().transform((value) => value || undefined),
  isActive: z.boolean(),
}).superRefine((coupon, ctx) => {
  if (coupon.type === "PERCENTAGE" && Number(coupon.value) > 100) ctx.addIssue({ code: "custom", path: ["value"], message: "Percentage cannot exceed 100" });
  if (Number(coupon.value) <= 0) ctx.addIssue({ code: "custom", path: ["value"], message: "Discount must be positive" });
  if (coupon.startsAt && coupon.expiresAt && coupon.expiresAt <= coupon.startsAt) ctx.addIssue({ code: "custom", path: ["expiresAt"], message: "Expiration must be after the start date" });
  if (coupon.isActive && coupon.expiresAt && coupon.expiresAt <= new Date()) ctx.addIssue({ code: "custom", path: ["expiresAt"], message: "An active coupon cannot already be expired" });
});

/* -------------------------------------------------------------------------- */
/* Support messaging (Phase 8)                                                */
/* -------------------------------------------------------------------------- */

export const conversationIdSchema = z.string().uuid("Invalid conversation ID");

/**
 * Message body rule shared by the customer and Admin send actions. Trimmed
 * and length-bounded server-side — the client-side character count is only
 * a convenience, never the enforcement point. Plain text only: content is
 * rendered as text in the UI (never `dangerouslySetInnerHTML`), so no HTML
 * sanitization step is needed beyond React's default escaping.
 */
export const supportMessageContentSchema = z
  .string()
  .trim()
  .min(1, "Message cannot be empty")
  .max(2000, "Message is too long (2000 characters max)");

export const supportConversationStatusSchema = z.enum(["OPEN", "CLOSED"]);
