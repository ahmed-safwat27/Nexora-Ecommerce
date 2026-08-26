"use client";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckIcon, MinusIcon, PlusIcon, ShoppingBagIcon } from "lucide-react";
import ProductPrice from "@/components/shared/product/product-price";
import { AvailabilityBadge } from "@/components/shared/catalog/availability-badge";
import { Button } from "@/components/ui/button";
import { useToastManager } from "@/components/ui/toast";
import { addItemToCart } from "@/lib/actions/cart.actions";
import { getDefaultVariant } from "@/lib/product-presentation";
import type { Product } from "@/lib/validators";
export default function AddToCart({ product }: { product: Product }) {
  const active = useMemo(() => product.variants.filter((variant) => variant.status === "ACTIVE"), [product.variants]);
  const initial = getDefaultVariant(active);
  const [variantId, setVariantId] = useState(initial?.id ?? "");
  const [quantity, setQuantity] = useState(1);
  const [state, setState] = useState<"idle" | "adding" | "added">("idle");
  const toast = useToastManager(); const router = useRouter();
  const selected = active.find((variant) => variant.id === variantId);
  function choose(id: string) { setVariantId(id); setQuantity(1); setState("idle"); }
  async function handleAdd() {
    if (!selected || selected.stock < quantity) return;
    setState("adding");
    try {
      const result = await addItemToCart({ productId: product.id, variantId: selected.id, quantity });
      if (result.success) { setState("added"); toast.add({ title: "Added to your cart", description: `${quantity} × ${product.name} · ${selected.name}`, type: "success", actionProps: { children: "Review cart", onClick: () => router.push("/cart") } }); router.refresh(); }
      else { setState("idle"); toast.add({ title: "Couldn’t add this option", description: result.message, type: "error" }); }
    } catch { setState("idle"); toast.add({ title: "Cart unavailable", description: "We couldn’t update your cart. Please try again.", type: "error" }); }
  }
  return <div className="space-y-5">
    <fieldset><legend className="mb-3 text-sm font-semibold">Choose an option</legend><div className="grid grid-cols-2 gap-2 sm:grid-cols-3">{active.map((variant) => { const unavailable = variant.stock <= 0; return <label key={variant.id} className={`relative rounded-xl border p-3 text-sm transition focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring ${variantId === variant.id ? "border-primary bg-primary/10" : "bg-background hover:border-foreground/30"} ${unavailable ? "cursor-not-allowed opacity-55" : "cursor-pointer"}`}><input className="sr-only" type="radio" name="variant" value={variant.id} checked={variantId === variant.id} disabled={unavailable} onChange={() => choose(variant.id)} /><span className="flex items-center justify-between gap-2 font-medium">{variant.name}{variantId === variant.id ? <CheckIcon aria-hidden="true" className="size-4 text-primary" /> : null}</span><span className="mt-1 block text-xs text-muted-foreground">{variant.sku}</span><span className="mt-2 block text-xs font-medium">{unavailable ? "Unavailable" : variant.stock <= 5 ? "Low stock" : "Available"}</span></label>; })}</div></fieldset>
    {selected ? <div aria-live="polite" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-background p-4"><div><p className="text-xs text-muted-foreground">Selected price</p><ProductPrice value={selected.price} compareAt={selected.compareAtPrice} className="text-xl" /></div><AvailabilityBadge stock={selected.stock} /></div> : <p className="rounded-xl border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive">No sellable option is currently available.</p>}
    <div className="grid gap-3 sm:grid-cols-[auto_1fr]"><div className="flex h-11 items-center rounded-lg border bg-background" aria-label="Quantity"><Button type="button" variant="ghost" size="icon" onClick={() => setQuantity((value) => Math.max(1, value - 1))} disabled={quantity <= 1 || state === "adding"} aria-label="Decrease quantity"><MinusIcon /></Button><output className="w-10 text-center font-semibold" aria-live="polite">{quantity}</output><Button type="button" variant="ghost" size="icon" onClick={() => setQuantity((value) => Math.min(selected?.stock ?? 1, value + 1))} disabled={!selected || quantity >= selected.stock || state === "adding"} aria-label="Increase quantity"><PlusIcon /></Button></div><Button size="lg" type="button" onClick={handleAdd} disabled={!selected || selected.stock < quantity || state === "adding"} className="w-full">{state === "added" ? <CheckIcon /> : <ShoppingBagIcon />}{state === "adding" ? "Adding…" : state === "added" ? "Added to cart" : "Add to cart"}</Button></div>
  </div>;
}
