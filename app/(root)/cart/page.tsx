"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";

import {
  Button,
  buttonVariants,
} from "@/components/ui/button";
import { useToastManager } from "@/components/ui/toast";
import ProductPrice from "@/components/shared/product/product-price";
import { Skeleton } from "@/components/ui/skeleton";
import {
  getCart,
  updateCartItem,
  removeCartItem,
  clearCart,
  applyCouponToCart,
  removeCouponFromCart,
} from "@/lib/actions/cart.actions";
import { Input } from "@/components/ui/input";
import type { CartItem } from "@/lib/validators";
import { FREE_SHIPPING_THRESHOLD } from "@/lib/constants/cart";
import {
  Trash2Icon,
  MinusIcon,
  PlusIcon,
  ShoppingCartIcon,
  ArrowLeftIcon,
} from "lucide-react";

type CartPageState = {
  items: CartItem[];
  itemsPrice: string;
  shippingPrice: string;
  taxPrice: string;
  totalPrice: string;
  discountPrice: string;
  currency: string;
  couponCode: string | null;
};

export default function CartPage() {
  const [cart, setCart] = useState<CartPageState | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isUpdating, setIsUpdating] = useState<string | null>(null);
  const [isClearing, setIsClearing] = useState(false);
  const [couponInput, setCouponInput] = useState("");
  const [isApplyingCoupon, setIsApplyingCoupon] = useState(false);

  const toastManager = useToastManager();

  // Load cart on mount
  useEffect(() => {
    let isMounted = true;

    async function fetchCart() {
      try {
        const result = await getCart();

        if (isMounted) {
          if (result.success && result.cart) {
            setCart(result.cart);
            if (result.errors?.length) toastManager.add({ title: "Your cart was refreshed", description: result.errors.join(" "), type: "warning" });
          } else if (result.message) {
            toastManager.add({
              title: "Error",
              description: result.message,
              type: "error",
            });
          }
        }
      } catch (error) {
        if (isMounted) {
          console.error("Failed to load cart:", error);

          toastManager.add({
            title: "Error",
            description: "Unable to load cart. Please try again.",
            type: "error",
          });
        }
      } finally {
        if (isMounted) {
          setIsLoading(false);
        }
      }
    }

    fetchCart();

    return () => {
      isMounted = false;
    };
  }, [toastManager]);

  async function fetchCart() {
    try {
      const result = await getCart();

      if (result.success && result.cart) {
        setCart(result.cart);
        if (result.errors?.length) toastManager.add({ title: "Your cart was refreshed", description: result.errors.join(" "), type: "warning" });
      } else if (result.message) {
        toastManager.add({
          title: "Error",
          description: result.message,
          type: "error",
        });

      }
    } catch (error) {
      console.error("Failed to load cart:", error);

      toastManager.add({
        title: "Error",
        description: "Unable to load cart. Please try again.",
        type: "error",
      });
    } finally {
      setIsLoading(false);
    }
  }

  async function handleUpdateQuantity(
    variantId: string,
    newQuantity: number,
  ) {
    if (newQuantity < 1) return;

    setIsUpdating(variantId);

    try {
      const result = await updateCartItem(variantId, newQuantity);

      if (result.success && result.cart) {
        setCart(result.cart);

        toastManager.add({
          title: "Cart updated",
          description: "Your cart has been updated.",
          type: "success",
        });
      } else if (result.message) {
        toastManager.add({
          title: "Unable to update",
          description: result.message,
          type: "error",
        });

        // Reload cart to sync with server state
        await fetchCart();
      }
    } catch (error) {
      console.error("Update quantity failed:", error);

      toastManager.add({
        title: "Error",
        description: "Unable to update quantity. Please try again.",
        type: "error",
      });

      await fetchCart();
    } finally {
      setIsUpdating(null);
    }
  }

  async function handleRemoveItem(variantId: string) {
    setIsUpdating(variantId);
    try {
      const result = await removeCartItem(variantId);

      if (result.success && result.cart) {
        setCart(result.cart);

        toastManager.add({
          title: "Item removed",
          description: "The item has been removed from your cart.",
          type: "success",
        });

        if (result.cart.items.length === 0) {
          // Cart is now empty - could redirect or show empty state
        }
      } else if (result.message) {
        toastManager.add({
          title: "Unable to remove",
          description: result.message,
          type: "error",
        });

        await fetchCart();
      }
    } catch (error) {
      console.error("Remove item failed:", error);

      toastManager.add({
        title: "Error",
        description: "Unable to remove item. Please try again.",
        type: "error",
      });

      await fetchCart();
    } finally {
      setIsUpdating(null);
    }
  }

  async function handleClearCart() {
    setIsClearing(true);

    try {
      const result = await clearCart();

      if (result.success && result.cart) {
        setCart(result.cart);

        toastManager.add({
          title: "Cart cleared",
          description: "All items have been removed from your cart.",
          type: "success",
        });
      } else if (result.message) {
        toastManager.add({
          title: "Unable to clear",
          description: result.message,
          type: "error",
        });

        await fetchCart();
      }
    } catch (error) {
      console.error("Clear cart failed:", error);

      toastManager.add({
        title: "Error",
        description: "Unable to clear your cart. Please try again.",
        type: "error",
      });

      await fetchCart();
    } finally {
      setIsClearing(false);
    }
  }

  async function handleCoupon(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setIsApplyingCoupon(true);
    const result = await applyCouponToCart(couponInput);
    if (result.success && result.cart) {
      setCart(result.cart);
      setCouponInput("");
      toastManager.add({ title: "Coupon applied", description: result.message, type: "success" });
    } else {
      toastManager.add({ title: "Coupon not applied", description: result.message, type: "error" });
    }
    setIsApplyingCoupon(false);
  }

  async function handleRemoveCoupon() {
    setIsApplyingCoupon(true);
    const result = await removeCouponFromCart();
    if (result.success && result.cart) setCart(result.cart);
    else toastManager.add({ title: "Coupon not removed", description: result.message, type: "error" });
    setIsApplyingCoupon(false);
  }

  if (isLoading) {
    return (
      <div className="mx-auto max-w-6xl space-y-6 py-4" aria-busy="true" aria-label="Loading your cart">
        <div className="space-y-2">
          <Skeleton className="h-3 w-40" />
          <Skeleton className="h-9 w-52" />
        </div>
        <div className="grid gap-6 lg:grid-cols-[1fr_22rem]"><div className="space-y-4">{Array.from({ length: 2 }).map((_, index) => <div key={index} className="flex gap-4 rounded-xl border p-4"><Skeleton className="size-24 shrink-0" /><div className="flex-1 space-y-3"><Skeleton className="h-5 w-2/3" /><Skeleton className="h-4 w-1/3" /><Skeleton className="h-9 w-28" /></div></div>)}</div><Skeleton className="h-72 rounded-xl" /></div>
      </div>
    );
  }

  const isEmpty = !cart || cart.items.length === 0;

  if (isEmpty) {
    return (
      <div className="mx-auto max-w-3xl py-8">
        <div className="flex min-h-[52vh] flex-col items-center justify-center gap-6 rounded-3xl border bg-card p-8 text-center">
          <div className="rounded-full border bg-background p-6">
            <ShoppingCartIcon className="h-12 w-12 text-muted-foreground" />
          </div>

          <div className="text-center">
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-primary">Your Nexora selection</p>
            <h1 className="mt-2 text-3xl font-black tracking-tight">
              Nothing here yet.
            </h1>

            <p className="mt-2 text-muted-foreground">
              Discover something worth carrying into the everyday.
            </p>
          </div>

          {/* Link is the only interactive element */}
          <Link
            href="/search"
            className={buttonVariants({
              className: "gap-2",
            })}
          >
            <ArrowLeftIcon className="h-4 w-4" />
            Explore the catalog
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl py-4">
      <div className="mb-8 flex items-start justify-between gap-4">
        <div className="flex items-start gap-4">
          {/* Link is the only interactive element */}
          <Link
            href="/"
            className={buttonVariants({
              variant: "outline",
              size: "icon",
              className: "mt-1 shrink-0",
            })}
            aria-label="Back to home"
          >
            <ArrowLeftIcon className="h-4 w-4" />
          </Link>

          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-primary">Review before checkout</p>
            <h1 className="mt-1 text-3xl font-black tracking-tight">
              Your cart
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {cart.items.reduce((sum, item) => sum + item.quantity, 0)} item{cart.items.reduce((sum, item) => sum + item.quantity, 0) === 1 ? "" : "s"} ready for checkout.
            </p>
          </div>
        </div>

        {cart.items.length > 0 && (
          <Button
            variant="destructive"
            onClick={handleClearCart}
            disabled={isClearing}
            className="mt-1 gap-2"
          >
            <Trash2Icon className="h-4 w-4" />
            {isClearing ? "Clearing..." : "Clear Cart"}
          </Button>
        )}
      </div>

      <div className="grid gap-8 lg:grid-cols-3">
        {/* Cart Items */}
        <div className="lg:col-span-2">
          <div className="flex flex-col gap-4">
            {cart.items.map((item) => (
              <div
                key={item.variantId}
                className={`flex flex-col gap-4 rounded-xl border bg-card p-4 transition-opacity sm:flex-row ${isUpdating === item.variantId ? "opacity-60" : ""}`}
              >
                {/* Product Image */}
                <Link
                  href={`/product/${item.slug}`}
                  className="relative aspect-square w-full shrink-0 overflow-hidden rounded-md bg-muted sm:w-24"
                >
                  <Image
                    src={item.image}
                    alt={item.name}
                    fill
                    sizes="(min-width: 640px) 96px, 100vw"
                    className="object-cover"
                  />
                </Link>

                {/* Product Details */}
                <div className="flex flex-1 flex-col gap-2">
                  <div className="flex justify-between">
                    <div>
                      <Link
                        href={`/product/${item.slug}`}
                        className="font-medium hover:underline"
                      >
                        {item.name}
                      </Link>

                      <p className="text-sm text-muted-foreground">
                        {item.variantName} · {item.sku}
                      </p>
                    </div>

                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={() =>
                        handleRemoveItem(item.variantId)
                      }
                      disabled={
                        isUpdating === item.variantId
                      }
                      className="shrink-0"
                      aria-label={`Remove ${item.name} from cart`}
                    >
                      <Trash2Icon className="h-4 w-4" />
                    </Button>
                  </div>

                  <div className="flex items-end justify-between pt-2">
                    {/* Quantity Controls */}
                    <div className="flex items-center gap-2">
                      <Button
                        variant="outline"
                        size="icon"
                        className="h-8 w-8"
                        onClick={() =>
                          handleUpdateQuantity(
                            item.variantId,
                            item.quantity - 1,
                          )
                        }
                        disabled={
                          isUpdating === item.variantId ||
                          item.quantity <= 1
                        }
                        aria-label={`Decrease ${item.name} quantity`}
                      >
                        <MinusIcon className="h-3 w-3" />
                      </Button>

                      <span className="w-8 text-center font-medium">
                        {item.quantity}
                      </span>

                      <Button
                        variant="outline"
                        size="icon"
                        className="h-8 w-8"
                        onClick={() =>
                          handleUpdateQuantity(
                            item.variantId,
                            item.quantity + 1,
                          )
                        }
                        disabled={
                          isUpdating === item.variantId
                        }
                        aria-label={`Increase ${item.name} quantity`}
                      >
                        <PlusIcon className="h-3 w-3" />
                      </Button>
                    </div>

                    {/* Item Total */}
                    <div className="text-right">
                      <ProductPrice
                        value={(
                          Number(item.price) * item.quantity
                        ).toFixed(2)}
                        className="text-lg font-bold"
                      />

                      {/* Changed p -> div to prevent nested <p> */}
                      <div className="text-xs text-muted-foreground">
                        <ProductPrice
                          value={item.price}
                          className="text-xs"
                        />{" "}
                        each
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Order Summary */}
        <div className="lg:col-span-1">
          <div className="sticky top-4 rounded-lg border bg-card p-6">
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">Review</p>
            <h2 className="mb-4 mt-1 text-xl font-semibold">
              Order summary
            </h2>

            <div className="flex flex-col gap-3 pb-4">
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">
                  Items (
                  {cart.items.reduce(
                    (sum, item) => sum + item.quantity,
                    0,
                  )}
                  )
                </span>

                <ProductPrice value={cart.itemsPrice} />
              </div>

              {cart.discountPrice !== "0.00" ? (
                <div className="flex justify-between text-sm text-success">
                  <span>Discount{cart.couponCode ? ` (${cart.couponCode})` : ""}</span>
                  <span>-<ProductPrice value={cart.discountPrice} /></span>
                </div>
              ) : null}

              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">
                  Shipping
                </span>

                {cart.shippingPrice === "0.00" ? (
                  <span className="font-medium text-success">
                    FREE
                  </span>
                ) : (
                  <ProductPrice value={cart.shippingPrice} />
                )}
              </div>

              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">
                  Tax
                </span>

                <ProductPrice value={cart.taxPrice} />
              </div>

              <div className="my-2 border-t" />

              <div className="flex justify-between font-semibold">
                <span>Total</span>

                <ProductPrice
                  value={cart.totalPrice}
                  className="text-xl"
                />
              </div>
            </div>

            {cart.couponCode ? (
              <div className="mb-4 flex items-center justify-between rounded-lg border border-success/30 bg-success/10 p-3 text-sm">
                <span><strong>{cart.couponCode}</strong> applied</span>
                <Button type="button" variant="ghost" size="sm" onClick={handleRemoveCoupon} disabled={isApplyingCoupon}>Remove</Button>
              </div>
            ) : (
              <form onSubmit={handleCoupon} className="mb-4 flex gap-2">
                <label className="sr-only" htmlFor="couponCode">Coupon code</label>
                <Input id="couponCode" value={couponInput} onChange={(event) => setCouponInput(event.target.value)} placeholder="Coupon code" autoComplete="off" />
                <Button type="submit" variant="outline" disabled={isApplyingCoupon || !couponInput.trim()}>{isApplyingCoupon ? "Checking…" : "Apply"}</Button>
              </form>
            )}

            {cart.shippingPrice !== "0.00" && (
              <p className="mb-4 text-xs text-muted-foreground">
                Add $
                {(
                  Number(FREE_SHIPPING_THRESHOLD) -
                  Number(cart.itemsPrice)
                ).toFixed(2)}{" "}
                more for free shipping
              </p>
            )}

            <Link
              href="/checkout"
              className={buttonVariants({ size: "lg", className: "w-full" })}
            >
              Proceed to Checkout
            </Link>

            <p className="mt-4 text-center text-xs text-muted-foreground">
              Prices and availability are verified again at checkout.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
