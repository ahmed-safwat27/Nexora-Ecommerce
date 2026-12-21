"use client";

import { useCartCount } from "@/components/shared/cart-count-context";
import { useEffect, useRef, useState } from "react";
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
import { useT } from "@/components/shared/locale-provider";
import { formatCount, formatMessage } from "@/lib/i18n";
import { formatMoney, formatNumber } from "@/lib/format";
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
  const { t, locale, lm } = useT();
  // Latest translations for the mount-only fetch effect (avoids refetching when the locale changes).
  const i18n = useRef({ t, lm });
  useEffect(() => {
    i18n.current = { t, lm };
  }, [t, lm]);
  const [cart, setCart] = useState<CartPageState | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isUpdating, setIsUpdating] = useState<string | null>(null);
  const [isClearing, setIsClearing] = useState(false);
  const [couponInput, setCouponInput] = useState("");
  const [isApplyingCoupon, setIsApplyingCoupon] = useState(false);

  const toastManager = useToastManager();
  const { syncFromCart } = useCartCount();

  // Load cart on mount
  useEffect(() => {
    let isMounted = true;

    async function fetchCart() {
      try {
        const result = await getCart();

        if (isMounted) {
          if (result.success && result.cart) {
        syncFromCart(result.cart);
            setCart(result.cart);
            if (result.errors?.length) toastManager.add({ title: i18n.current.t.cartRefreshed, description: result.errors.map(i18n.current.lm).join(" "), type: "warning" });
          } else if (result.message) {
            toastManager.add({
              title: i18n.current.t.errorTitle,
              description: i18n.current.lm(result.message),
              type: "error",
            });
          }
        }
      } catch (error) {
        if (isMounted) {
          console.error("Failed to load cart:", error);

          toastManager.add({
            title: i18n.current.t.errorTitle,
            description: i18n.current.t.unableLoadCart,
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
  }, [toastManager, syncFromCart]);

  async function fetchCart() {
    try {
      const result = await getCart();

      if (result.success && result.cart) {
        syncFromCart(result.cart);
        setCart(result.cart);
        if (result.errors?.length) toastManager.add({ title: t.cartRefreshed, description: result.errors.map(lm).join(" "), type: "warning" });
      } else if (result.message) {
        toastManager.add({
          title: t.errorTitle,
          description: lm(result.message),
          type: "error",
        });

      }
    } catch (error) {
      console.error("Failed to load cart:", error);

      toastManager.add({
        title: t.errorTitle,
        description: t.unableLoadCart,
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
        syncFromCart(result.cart);
        setCart(result.cart);

        toastManager.add({
          title: t.cartUpdated,
          description: t.cartHasBeenUpdated,
          type: "success",
        });
      } else if (result.message) {
        toastManager.add({
          title: t.unableToUpdate,
          description: lm(result.message),
          type: "error",
        });

        // Reload cart to sync with server state
        await fetchCart();
      }
    } catch (error) {
      console.error("Update quantity failed:", error);

      toastManager.add({
        title: t.errorTitle,
        description: t.unableUpdateQuantity,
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
        syncFromCart(result.cart);
        setCart(result.cart);

        toastManager.add({
          title: t.itemRemoved,
          description: t.itemRemovedText,
          type: "success",
        });

        if (result.cart.items.length === 0) {
          // Cart is now empty - could redirect or show empty state
        }
      } else if (result.message) {
        toastManager.add({
          title: t.unableToRemove,
          description: lm(result.message),
          type: "error",
        });

        await fetchCart();
      }
    } catch (error) {
      console.error("Remove item failed:", error);

      toastManager.add({
        title: t.errorTitle,
        description: t.unableRemoveItem,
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
        syncFromCart(result.cart);
        setCart(result.cart);

        toastManager.add({
          title: t.cartCleared,
          description: t.cartClearedText,
          type: "success",
        });
      } else if (result.message) {
        toastManager.add({
          title: t.unableToClear,
          description: lm(result.message),
          type: "error",
        });

        await fetchCart();
      }
    } catch (error) {
      console.error("Clear cart failed:", error);

      toastManager.add({
        title: t.errorTitle,
        description: t.unableClearCart,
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
        syncFromCart(result.cart);
      setCart(result.cart);
      setCouponInput("");
      toastManager.add({ title: t.couponApplied, description: lm(result.message), type: "success" });
    } else {
      toastManager.add({ title: t.couponNotApplied, description: lm(result.message), type: "error" });
    }
    setIsApplyingCoupon(false);
  }

  async function handleRemoveCoupon() {
    setIsApplyingCoupon(true);
    const result = await removeCouponFromCart();
    if (result.success && result.cart) { syncFromCart(result.cart); setCart(result.cart); }
    else toastManager.add({ title: t.couponNotRemoved, description: lm(result.message), type: "error" });
    setIsApplyingCoupon(false);
  }

  if (isLoading) {
    return (
      <div className="mx-auto max-w-6xl space-y-6 py-4" aria-busy="true"><span role="status" className="sr-only">{t.loadingYourCart}</span>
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
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-primary-text">{t.yourNexoraSelection}</p>
            <h1 className="mt-2 text-3xl font-black tracking-tight">
              {t.nothingHereYet}
            </h1>

            <p className="mt-2 text-muted-foreground">
              {t.discoverSomething}
            </p>
          </div>

          {/* Link is the only interactive element */}
          <Link
            href="/search"
            className={buttonVariants({
              className: "gap-2",
            })}
          >
            <ArrowLeftIcon className="h-4 w-4 rtl:rotate-180" />
            {t.exploreTheCatalog}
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
            aria-label={t.backToHome}
          >
            <ArrowLeftIcon className="h-4 w-4 rtl:rotate-180" />
          </Link>

          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-primary-text">{t.reviewBeforeCheckout}</p>
            <h1 className="mt-1 text-3xl font-black tracking-tight">
              {t.yourCart}
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {formatCount(locale, "cartItemsReady", cart.items.reduce((sum, item) => sum + item.quantity, 0))}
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
            {isClearing ? t.clearing : t.clearCart}
          </Button>
        )}
      </div>

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-3">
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
                        {item.variantName} · <bdi dir="ltr">{item.sku}</bdi>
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
                      aria-label={formatMessage(t.removeItemFromCart, { name: item.name })}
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
                        aria-label={formatMessage(t.decreaseItemQty, { name: item.name })}
                      >
                        <MinusIcon className="h-3 w-3" />
                      </Button>

                      <span className="w-8 text-center font-medium">
                        {formatNumber(locale, item.quantity)}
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
                        aria-label={formatMessage(t.increaseItemQty, { name: item.name })}
                      >
                        <PlusIcon className="h-3 w-3" />
                      </Button>
                    </div>

                    {/* Item Total */}
                    <div className="text-end">
                      <ProductPrice locale={locale}
                        value={(
                          Number(item.price) * item.quantity
                        ).toFixed(2)}
                        className="text-lg font-bold"
                      />

                      {/* Changed p -> div to prevent nested <p> */}
                      <div className="text-xs text-muted-foreground">
                        <ProductPrice locale={locale}
                          value={item.price}
                          className="text-xs"
                        />{" "}
                        {t.each}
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
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">{t.reviewLabel}</p>
            <h2 className="mb-4 mt-1 text-xl font-semibold">
              {t.orderSummary}
            </h2>

            <div className="flex flex-col gap-3 pb-4">
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">
                  {formatMessage(t.itemsWithCount, { count: formatNumber(locale, cart.items.reduce((sum, item) => sum + item.quantity, 0)) })}
                </span>

                <ProductPrice locale={locale} value={cart.itemsPrice} />
              </div>

              {cart.discountPrice !== "0.00" ? (
                <div className="flex justify-between text-sm text-success-text">
                  <span>{t.discount}{cart.couponCode ? ` (${cart.couponCode})` : ""}</span>
                  <span>-<ProductPrice locale={locale} value={cart.discountPrice} /></span>
                </div>
              ) : null}

              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">
                  {t.shipping}
                </span>

                {cart.shippingPrice === "0.00" ? (
                  <span className="font-medium text-success-text">
                    {t.freeLabel}
                  </span>
                ) : (
                  <ProductPrice locale={locale} value={cart.shippingPrice} />
                )}
              </div>

              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">
                  {t.tax}
                </span>

                <ProductPrice locale={locale} value={cart.taxPrice} />
              </div>

              <div className="my-2 border-t" />

              <div className="flex justify-between font-semibold">
                <span>{t.total}</span>

                <ProductPrice locale={locale}
                  value={cart.totalPrice}
                  className="text-xl"
                />
              </div>
            </div>

            {cart.couponCode ? (
              <div className="mb-4 flex items-center justify-between rounded-lg border border-success/30 bg-success/10 p-3 text-sm">
                <span>{formatMessage(t.codeApplied, { code: cart.couponCode })}</span>
                <Button type="button" variant="ghost" size="sm" onClick={handleRemoveCoupon} disabled={isApplyingCoupon}>{t.remove}</Button>
              </div>
            ) : (
              <form onSubmit={handleCoupon} className="mb-4 flex gap-2">
                <label className="sr-only" htmlFor="couponCode">{t.couponCode}</label>
                <Input id="couponCode" value={couponInput} onChange={(event) => setCouponInput(event.target.value)} placeholder={t.couponCode} autoComplete="off" />
                <Button type="submit" variant="outline" disabled={isApplyingCoupon || !couponInput.trim()}>{isApplyingCoupon ? t.checking : t.apply}</Button>
              </form>
            )}

            {cart.shippingPrice !== "0.00" && (
              <p className="mb-4 text-xs text-muted-foreground">
                {formatMessage(t.addMoreForFreeShipping, { amount: formatMoney(locale, Number(FREE_SHIPPING_THRESHOLD) - Number(cart.itemsPrice), cart.currency) })}
              </p>
            )}

            <Link
              href="/checkout"
              className={buttonVariants({ size: "lg", className: "w-full" })}
            >
              {t.proceedToCheckout}
            </Link>

            <p className="mt-4 text-center text-xs text-muted-foreground">
              {t.pricesVerifiedAtCheckout}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
