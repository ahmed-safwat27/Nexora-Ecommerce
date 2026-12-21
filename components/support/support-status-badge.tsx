import { Badge, type BadgeVariant } from "@/components/ui/badge";
import type { SupportStatus } from "@/lib/support/model";

const VARIANT: Record<SupportStatus, BadgeVariant> = {
  OPEN: "info",
  WAITING_FOR_CUSTOMER: "warning",
  RESOLVED: "success",
  CLOSED: "default",
};

/** Status is always shown as TEXT (the label), never by colour alone. The caller passes the localized label. */
export function SupportStatusBadge({ status, label }: { status: SupportStatus; label: string }) {
  return <Badge variant={VARIANT[status]}>{label}</Badge>;
}
