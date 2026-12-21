"use client";

import { useCartCount } from "@/components/shared/cart-count-context";
import { useId, useMemo, useState, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import { CheckIcon, MinusIcon, PlusIcon, ShoppingBagIcon } from "lucide-react";
import ProductPrice from "@/components/shared/product/product-price";
import { AvailabilityBadge } from "@/components/shared/catalog/availability-badge";
import { Badge } from "@/components/ui/container";
import { Button } from "@/components/ui/button";
import { useToastManager } from "@/components/ui/toast";
import { addItemToCart } from "@/lib/actions/cart.actions";
import { LOW_STOCK_THRESHOLD } from "@/lib/constants";
import { getDefaultVariant, getSaleInfo } from "@/lib/product-presentation";
import { clampQuantity, getVariantDetailLine } from "@/lib/variant-presentation";
import type { Product } from "@/lib/validators";
import { useT } from "@/components/shared/locale-provider";
import { formatNumber } from "@/lib/format";
import { formatMessage, getIntlLocale } from "@/lib/i18n";

export default function AddToCart({ product }: { product: Product }) {
  const { t, locale, lm } = useT();
  const ids = useId();
  const optionsLabelId = `${ids}-options`;
  const quantityLabelId = `${ids}-quantity`;
  const active = useMemo(() => product.variants.filter((variant) => variant.status === "ACTIVE"), [product.variants]);
  const initial = getDefaultVariant(active);
  const [variantId, setVariantId] = useState(initial?.id ?? "");
  const [quantity, setQuantity] = useState(1);
  const [state, setState] = useState<"idle" | "adding" | "added">("idle");
  const toast = useToastManager();
  const router = useRouter();
  const { syncFromCart } = useCartCount();
  const selected = active.find((variant) => variant.id === variantId);
  const maxQuantity = Math.max(selected?.stock ?? 0, 1);
  const soldOut = !selected || selected.stock <= 0;
  const pricesVary = new Set(active.map((variant) => Number(variant.price))).size > 1;
  const money = (value: string) => new Intl.NumberFormat(getIntlLocale(locale), { style: "currency", currency: "EGP" }).format(Number(value));
  const sale = selected ? getSaleInfo(selected.price, selected.compareAtPrice) : null;

  function choose(id: string) {
    setVariantId(id);
    setQuantity(1);
    setState("idle");
  }

  // Every quantity change clears the "Added" confirmation, so the button
  // never claims that the *new* quantity was added.
  function changeQuantity(next: number) {
    setQuantity(clampQuantity(next, selected?.stock ?? 0));
    setState((current) => (current === "added" ? "idle" : current));
  }

  function onQuantityKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (state === "adding" || soldOut) return;
    const handlers: Record<string, number> = { ArrowUp: quantity + 1, ArrowDown: quantity - 1, PageUp: quantity + 5, PageDown: quantity - 5, Home: 1, End: maxQuantity };
    if (event.key in handlers) {
      event.preventDefault();
      changeQuantity(handlers[event.key]);
    }
  }

  async function handleAdd() {
    if (!selected || selected.stock < quantity) return;
    setState("adding");
    try {
      const result = await addItemToCart({ productId: product.id, variantId: selected.id, quantity });
      if (result.success) {
        syncFromCart(result.cart);
        setState("added");
        toast.add({ title: t.addedToYourCart, description: `${formatNumber(locale, quantity)} × ${product.name} · ${selected.name}`, type: "success", actionProps: { children: t.reviewCart, onClick: () => router.push("/cart") } });
        router.refresh();
      } else {
        setState("idle");
        toast.add({ title: t.couldntAddOption, description: lm(result.message), type: "error", priority: "high" });
      }
    } catch {
      setState("idle");
      toast.add({ title: t.cartUnavailable, description: t.cartUpdateFailedTryAgain, type: "error", priority: "high" });
    }
  }

  const buttonLabel = state === "adding" ? t.adding : state === "added" ? t.addedToCart : soldOut ? t.soldOut : t.addToCart;

  return (
    <div className="space-y-5">
      <fieldset>
        <legend id={optionsLabelId} className="mb-3 text-sm font-semibold">{t.chooseAnOption}</legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {active.map((variant) => {
            const unavailable = variant.stock <= 0;
            const isSelected = variantId === variant.id;
            const detail = getVariantDetailLine(variant);
            const tileSale = getSaleInfo(variant.price, variant.compareAtPrice);
            return (
              <label
                key={variant.id}
                className={`relative rounded-xl border p-3 text-sm transition focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring ${isSelected ? "border-primary bg-primary/10 ring-1 ring-primary" : "bg-background hover:border-foreground/30"} ${unavailable ? "cursor-not-allowed opacity-55" : "cursor-pointer"}`}
              >
                <input className="sr-only" type="radio" name="variant" value={variant.id} checked={isSelected} disabled={unavailable} onChange={() => choose(variant.id)} />
                <span dir="auto" className="flex items-center justify-between gap-2 font-medium">
                  {variant.name}
                  {isSelected ? <CheckIcon aria-hidden="true" className="size-4 text-primary" /> : null}
                </span>
                {detail ? <span dir="auto" className="mt-1 block text-xs text-muted-foreground">{detail}</span> : null}
                {pricesVary ? (
                  <span className="mt-1 block text-xs font-medium tabular-nums">
                    {money(variant.price)}
                    {tileSale ? <span className="sr-only"> ({t.sale})</span> : null}
                  </span>
                ) : null}
                <span className="mt-1 block text-xs text-muted-foreground">{t.skuLabel} <bdi dir="ltr">{variant.sku}</bdi></span>
                {unavailable || variant.stock <= LOW_STOCK_THRESHOLD ? (
                  <span className="mt-2 block text-xs font-medium">{unavailable ? t.unavailable : t.lowStock}</span>
                ) : null}
              </label>
            );
          })}
        </div>
      </fieldset>

      {selected ? (
        <div aria-live="polite" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-background p-4">
          <div>
            <p className="text-xs text-muted-foreground">{t.selectedPrice}</p>
            <div className="flex flex-wrap items-center gap-2">
              <ProductPrice value={selected.price} compareAt={selected.compareAtPrice} className="text-xl" locale={locale} />
              {sale ? (
                <Badge variant="destructive">
                  {sale.percentOff ? formatMessage(t.percentOff, { percent: new Intl.NumberFormat(getIntlLocale(locale), { style: "percent" }).format(sale.percentOff / 100) }) : t.sale}
                </Badge>
              ) : null}
            </div>
          </div>
          <AvailabilityBadge stock={selected.stock} locale={locale} />
        </div>
      ) : (
        <p className="rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive-text">{t.noSellableOption}</p>
      )}

      <div className="grid gap-3 sm:grid-cols-[auto_1fr]">
        <div role="group" aria-labelledby={quantityLabelId} className="flex items-center gap-3 sm:flex-col sm:items-start sm:gap-1">
          <span id={quantityLabelId} className="text-xs font-medium text-muted-foreground">{t.quantity}</span>
          <div className="flex h-11 items-center rounded-lg border bg-background">
            <Button type="button" variant="ghost" size="icon" onClick={() => changeQuantity(quantity - 1)} disabled={soldOut || quantity <= 1 || state === "adding"} aria-label={t.decreaseQuantity}>
              <MinusIcon />
            </Button>
            <div
              role="spinbutton"
              tabIndex={soldOut ? -1 : 0}
              aria-labelledby={quantityLabelId}
              aria-valuemin={1}
              aria-valuemax={maxQuantity}
              aria-valuenow={quantity}
              aria-valuetext={formatMessage(t.quantityRangeValue, { count: formatNumber(locale, quantity), max: formatNumber(locale, maxQuantity) })}
              aria-disabled={soldOut || undefined}
              onKeyDown={onQuantityKeyDown}
              className="w-10 rounded-sm text-center font-semibold tabular-nums outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              {formatNumber(locale, quantity)}
            </div>
            <Button type="button" variant="ghost" size="icon" onClick={() => changeQuantity(quantity + 1)} disabled={soldOut || quantity >= maxQuantity || state === "adding"} aria-label={t.increaseQuantity}>
              <PlusIcon />
            </Button>
          </div>
        </div>
        <Button size="lg" type="button" onClick={handleAdd} loading={state === "adding"} disabled={soldOut || selected.stock < quantity} className="w-full self-end sm:h-11">
          {state === "added" ? <CheckIcon /> : <ShoppingBagIcon />}
          {buttonLabel}
        </Button>
      </div>
    </div>
  );
}
