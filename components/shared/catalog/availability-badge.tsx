import { getAvailability } from "@/lib/product-presentation";
import { cn } from "@/lib/utils";
export function AvailabilityBadge({ stock, className }: { stock: number; className?: string }) {
  const availability = getAvailability(stock);
  return <span className={cn("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium", availability.tone === "available" && "border-success/30 bg-success/10 text-success", availability.tone === "warning" && "border-warning/30 bg-warning/10 text-warning", availability.tone === "unavailable" && "border-destructive/30 bg-destructive/10 text-destructive", className)}><span aria-hidden="true" className="size-1.5 rounded-full bg-current" />{availability.label}</span>;
}
