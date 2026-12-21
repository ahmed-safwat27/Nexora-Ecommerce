"use client";
import { useActionState } from "react";
import { adjustInventoryAction, type OperationState } from "@/lib/actions/admin-operations.actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { useT } from "@/components/shared/locale-provider";
import { enumLabel } from "@/lib/enum-labels";
const initial: OperationState = {};
export function InventoryAdjustmentForm({ variantId }: { variantId: string }) {
  const [state, action, pending] = useActionState(adjustInventoryAction, initial);
  const { t, lm, locale } = useT();
  return <form action={action} className="grid min-w-72 gap-2 sm:grid-cols-[6rem_1fr_auto]"><input type="hidden" name="variantId" value={variantId}/><Input name="adjustment" type="number" placeholder={t.adjustmentPlaceholder} aria-label={t.stockAdjustment} required/><Select name="reason" aria-label={t.adjustmentReason} defaultValue="RESTOCK">{(["RESTOCK","DAMAGE","CORRECTION","RETURN","MANUAL_ADJUSTMENT"] as const).map((reason) => <option key={reason} value={reason}>{enumLabel(locale, "inventoryReason", reason)}</option>)}</Select><Button type="submit" size="sm" disabled={pending}>{pending ? t.savingEllipsis : t.adjust}</Button><Input name="note" placeholder={t.adjustmentNotePlaceholder} aria-label={t.adjustmentNote} className="sm:col-span-2"/><span role="status" className={`text-xs ${state.success ? "text-success-text" : "text-destructive-text"}`}>{lm(state.message)}</span></form>;
}
