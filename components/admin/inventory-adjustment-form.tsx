"use client";
import { useActionState } from "react";
import { adjustInventoryAction, type OperationState } from "@/lib/actions/admin-operations.actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
const initial: OperationState = {};
export function InventoryAdjustmentForm({ variantId }: { variantId: string }) {
  const [state, action, pending] = useActionState(adjustInventoryAction, initial);
  return <form action={action} className="grid min-w-72 gap-2 sm:grid-cols-[6rem_1fr_auto]"><input type="hidden" name="variantId" value={variantId}/><Input name="adjustment" type="number" placeholder="Example: +10 or -2" aria-label="Stock adjustment" required/><Select name="reason" aria-label="Adjustment reason" defaultValue="RESTOCK"><option value="RESTOCK">Restock</option><option value="DAMAGE">Damage</option><option value="CORRECTION">Correction</option><option value="RETURN">Return</option><option value="MANUAL_ADJUSTMENT">Manual</option></Select><Button type="submit" size="sm" disabled={pending}>{pending ? "Saving…" : "Adjust"}</Button><Input name="note" placeholder="Example: Received supplier shipment" aria-label="Adjustment note" className="sm:col-span-2"/><span role="status" className={`text-xs ${state.success ? "text-success" : "text-destructive"}`}>{state.message}</span></form>;
}
